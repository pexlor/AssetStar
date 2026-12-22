// 用户级完整备份：生成可校验的业务数据归档，并在单一事务中预览或恢复账本。

package httpapi

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"assetstar-go/internal/database"
	"assetstar-go/internal/service"
)

const (
	backupFormat               = "assetstar-user-backup"
	backupVersion              = 2
	maxBackupArchiveBytes      = 64 << 20
	maxBackupEntryBytes        = 64 << 20
	maxBackupUncompressedBytes = 64 << 20
	maxBackupRows              = 1000000
	backupManifestName         = "manifest.json"
	backupDataName             = "data.json"
)

// backupExcludedTables 列出不属于用户级备份范围、恢复时也不会被修改的认证、审计与公共缓存表。
var backupExcludedTables = []string{
	"users",
	"sessions",
	"api_tokens",
	"mutation_requests",
	"operation_logs",
	"backup_metadata",
	"backup_outbox",
	"exchange_rates",
	"exchange_rate_history",
	"market_daily_prices",
	"market_quotes",
	"market_sync_state",
	"market_return_cache",
	"market_returns",
	"market_refresh_runs",
}

// backupDeleteOrder 按子表优先顺序列出恢复前清理的用户业务表，避免外键级联干扰。
var backupDeleteOrder = []string{
	"account_daily_balances",
	"asset_daily_snapshots",
	"asset_history",
	"change_sets",
	"asset_observations",
	"asset_account_links",
	"assets",
	"accounts",
	"retirement_goal_items",
	"salary_day_records",
	"salary_settings",
	"freedom_settings",
	"income_settings",
}

// backupInsertOrder 按父表优先顺序列出恢复时写入的用户业务表，确保归属、资产和账户先存在。
var backupInsertOrder = []string{
	"assets",
	"income_settings",
	"freedom_settings",
	"salary_settings",
	"salary_day_records",
	"retirement_goal_items",
	"asset_history",
	"accounts",
	"asset_account_links",
	"asset_observations",
	"change_sets",
	"asset_daily_snapshots",
	"account_daily_balances",
}

// backupGlobalIDTables 列出使用全局自增主键、恢复时必须重新分配编号的用户业务表。
var backupGlobalIDTables = []string{
	"assets",
	"accounts",
	"retirement_goal_items",
	"asset_history",
	"asset_account_links",
	"asset_observations",
	"change_sets",
}

// backupManifestTable 描述单张备份表的行数与规范 JSON 摘要。
type backupManifestTable struct {
	Rows   int    `json:"rows"`
	SHA256 string `json:"sha256"`
}

// backupManifest 描述用户级备份的格式版本、数据校验和及逐表摘要。
type backupManifest struct {
	Format     string                         `json:"format"`
	Version    int                            `json:"version"`
	CreatedAt  string                         `json:"created_at"`
	DataSHA256 string                         `json:"data_sha256"`
	Tables     map[string]backupManifestTable `json:"tables"`
}

// backupData 保存按类别组织的业务表行，每行由规范列名映射到原始 JSON 值。
type backupData struct {
	Tables map[string][]map[string]json.RawMessage `json:"tables"`
}

// parsedBackup 保存已通过格式、摘要、列类型和主键校验的备份内容。
type parsedBackup struct {
	manifest backupManifest
	tables   map[string][]map[string]any
}

// backupFileArchive 保存从 ZIP 中解出的清单和数据文件原始字节。
type backupFileArchive struct {
	manifest []byte
	data     []byte
}

// backupColumnKind 描述备份列的 JSON 类型及是否允许为空。
type backupColumnKind struct {
	kind     string
	nullable bool
}

// backupRemapper 将备份中的旧编号映射到本次恢复分配的全局新编号。
type backupRemapper struct {
	userID        int64
	ids           map[string]map[int64]int64
	synthetic     map[string]map[int64]int64
	nextSynthetic map[string]int64
}

// backupInvalid 构造备份内容无效的业务错误。
func backupInvalid(message string) error {
	return &service.APIError{Status: http.StatusBadRequest, Code: "invalid_backup", Message: message}
}

// backupTooLarge 构造备份文件超出限制的业务错误。
func backupTooLarge(message string) error {
	return &service.APIError{Status: http.StatusRequestEntityTooLarge, Code: "backup_too_large", Message: message}
}

// quoteBackupIdent 使用反引号引用受白名单约束的 SQLite 标识符。
func quoteBackupIdent(name string) string {
	return "`" + strings.ReplaceAll(name, "`", "``") + "`"
}

// sha256Hex 返回字节内容的十六进制 SHA-256 摘要。
func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// backupTablesByName 将白名单表定义整理为按名称索引的映射。
func backupTablesByName(tables []database.UserBackupTable) map[string]database.UserBackupTable {
	result := make(map[string]database.UserBackupTable, len(tables))
	for _, table := range tables {
		result[table.Name] = table
	}
	return result
}

// backupTableRows 在只读事务中读取当前用户的单张业务表并转为规范化列值。
func backupTableRows(ctx context.Context, tx *sql.Tx, userID int64, table database.UserBackupTable) ([]map[string]json.RawMessage, error) {
	columns := make([]string, len(table.Columns))
	for i, column := range table.Columns {
		columns[i] = quoteBackupIdent(column)
	}
	keys := make([]string, len(table.Keys))
	for i, key := range table.Keys {
		keys[i] = quoteBackupIdent(key)
	}
	query := "SELECT " + strings.Join(columns, ",") + " FROM " + quoteBackupIdent(table.Name) + " WHERE user_id=? ORDER BY " + strings.Join(keys, ",")
	rows, err := tx.QueryContext(ctx, query, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	values := make([]any, len(table.Columns))
	dest := make([]any, len(values))
	for i := range values {
		dest[i] = &values[i]
	}
	result := make([]map[string]json.RawMessage, 0)
	seenRows := 0
	for rows.Next() {
		seenRows++
		if seenRows > maxBackupRows {
			return nil, backupTooLarge("备份行数超过限制")
		}
		if err = rows.Scan(dest...); err != nil {
			return nil, err
		}
		row := make(map[string]json.RawMessage, len(table.Columns))
		for i, column := range table.Columns {
			value := values[i]
			if raw, ok := value.([]byte); ok {
				value = string(raw)
			}
			encoded, err := json.Marshal(value)
			if err != nil {
				return nil, err
			}
			row[column] = encoded
		}
		result = append(result, row)
	}
	return result, rows.Err()
}

// backupTableDigest 按列顺序规范化单张表的行并计算 SHA-256，避免 JSON 键顺序影响校验。
func backupTableDigest(columns []string, rows []map[string]json.RawMessage) (string, error) {
	hash := sha256.New()
	hash.Write([]byte{'['})
	for rowIndex, row := range rows {
		if rowIndex > 0 {
			hash.Write([]byte{','})
		}
		hash.Write([]byte{'{'})
		for columnIndex, column := range columns {
			if columnIndex > 0 {
				hash.Write([]byte{','})
			}
			key, _ := json.Marshal(column)
			hash.Write(key)
			hash.Write([]byte{':'})
			raw, ok := row[column]
			if !ok {
				return "", fmt.Errorf("备份缺少列 %s", column)
			}
			var compact bytes.Buffer
			if err := json.Compact(&compact, raw); err != nil {
				return "", err
			}
			hash.Write(compact.Bytes())
		}
		hash.Write([]byte{'}'})
	}
	hash.Write([]byte{']'})
	return hex.EncodeToString(hash.Sum(nil)), nil
}

// buildBackupArchive 读取用户业务表并生成带清单和校验和的备份 ZIP。
func buildBackupArchive(ctx context.Context, tx *sql.Tx, userID int64, tables []database.UserBackupTable) ([]byte, backupManifest, error) {
	data := backupData{Tables: make(map[string][]map[string]json.RawMessage, len(tables))}
	manifest := backupManifest{Format: backupFormat, Version: backupVersion, CreatedAt: time.Now().UTC().Format(time.RFC3339), Tables: make(map[string]backupManifestTable, len(tables))}
	for _, table := range tables {
		rows, err := backupTableRows(ctx, tx, userID, table)
		if err != nil {
			return nil, manifest, err
		}
		digest, err := backupTableDigest(table.Columns, rows)
		if err != nil {
			return nil, manifest, err
		}
		data.Tables[table.Name] = rows
		manifest.Tables[table.Name] = backupManifestTable{Rows: len(rows), SHA256: digest}
	}
	dataRaw, err := json.Marshal(data)
	if err != nil {
		return nil, manifest, err
	}
	if len(dataRaw) > maxBackupUncompressedBytes {
		return nil, manifest, backupTooLarge("备份数据过大，请先清理历史记录后重试")
	}
	manifest.DataSHA256 = sha256Hex(dataRaw)
	manifestRaw, err := json.Marshal(manifest)
	if err != nil {
		return nil, manifest, err
	}
	var buf bytes.Buffer
	archive := zip.NewWriter(&buf)
	for _, file := range []struct {
		name string
		data []byte
	}{{backupManifestName, manifestRaw}, {backupDataName, dataRaw}} {
		writer, err := archive.Create(file.name)
		if err != nil {
			return nil, manifest, err
		}
		if _, err = writer.Write(file.data); err != nil {
			return nil, manifest, err
		}
	}
	if err = archive.Close(); err != nil {
		return nil, manifest, err
	}
	if buf.Len() > maxBackupArchiveBytes {
		return nil, manifest, backupTooLarge("备份归档过大，请先清理历史记录后重试")
	}
	return buf.Bytes(), manifest, nil
}

// backupDownload 处理当前用户完整备份下载，使用只读事务且不刷新行情或写入数据。
func (a *app) backupDownload(w http.ResponseWriter, r *http.Request) {
	u := a.need(w, r)
	if u == nil {
		return
	}
	if r.Method != http.MethodGet {
		apiError(w, http.StatusMethodNotAllowed, "method_not_allowed", "方法不允许")
		return
	}
	tx, err := a.db.BeginTx(r.Context(), &sql.TxOptions{ReadOnly: true})
	if err != nil {
		writeAPIError(w, err)
		return
	}
	defer tx.Rollback()
	tables := database.UserBackupTables()
	archive, manifest, err := buildBackupArchive(r.Context(), tx, u.ID, tables)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	if err = tx.Commit(); err != nil {
		writeAPIError(w, err)
		return
	}
	fileName := "assetstar-backup-" + strings.ReplaceAll(marketDate(), "-", "") + ".zip"
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="`+fileName+`"`)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Backup-Version", strconv.Itoa(manifest.Version))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(archive)
}

// unpackBackupZip 严格检查归档条目、大小与解压上限，只接受清单和数据两个普通文件。
func unpackBackupZip(raw []byte) (backupFileArchive, error) {
	var archive backupFileArchive
	if len(raw) == 0 {
		return archive, backupInvalid("请选择有效的备份文件")
	}
	if len(raw) > maxBackupArchiveBytes {
		return archive, backupTooLarge("备份文件不能超过 64 MiB")
	}
	reader, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return archive, backupInvalid("备份文件不是有效的 ZIP 归档")
	}
	seen := map[string]bool{}
	var declaredTotal uint64
	var actualTotal int
	for _, file := range reader.File {
		if file.FileInfo().IsDir() || strings.HasSuffix(file.Name, "/") {
			return archive, backupInvalid("备份归档不能包含目录")
		}
		if file.Name != backupManifestName && file.Name != backupDataName {
			return archive, backupInvalid("备份归档包含未知文件")
		}
		if seen[file.Name] {
			return archive, backupInvalid("备份归档包含重复文件")
		}
		seen[file.Name] = true
		if file.Flags&0x1 != 0 {
			return archive, backupInvalid("备份归档不能加密")
		}
		if file.UncompressedSize64 > maxBackupEntryBytes {
			return archive, backupTooLarge("备份解压后过大")
		}
		declaredTotal += file.UncompressedSize64
		if declaredTotal > maxBackupUncompressedBytes {
			return archive, backupTooLarge("备份解压后过大")
		}
		entry, err := file.Open()
		if err != nil {
			return archive, backupInvalid("无法读取备份归档内容")
		}
		content, readErr := io.ReadAll(io.LimitReader(entry, maxBackupEntryBytes+1))
		closeErr := entry.Close()
		if readErr != nil {
			return archive, backupInvalid("无法读取备份归档内容")
		}
		if closeErr != nil {
			return archive, backupInvalid("无法读取备份归档内容")
		}
		if len(content) > maxBackupEntryBytes {
			return archive, backupTooLarge("备份解压后过大")
		}
		actualTotal += len(content)
		if actualTotal > maxBackupUncompressedBytes {
			return archive, backupTooLarge("备份解压后过大")
		}
		if file.Name == backupManifestName {
			archive.manifest = content
		} else {
			archive.data = content
		}
	}
	if !seen[backupManifestName] || !seen[backupDataName] {
		return archive, backupInvalid("备份归档缺少清单或数据文件")
	}
	return archive, nil
}

// decodeStrictBackupJSON 严格解析单个 JSON 值并拒绝未知字段和尾随内容。
func decodeStrictBackupJSON(raw []byte, dst any) error {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dst); err != nil {
		return err
	}
	var extra any
	if err := decoder.Decode(&extra); !errors.Is(err, io.EOF) {
		return errors.New("JSON 只能包含一个对象")
	}
	return nil
}

// validHexDigest 验证字符串是否为 64 位十六进制 SHA-256 摘要。
func validHexDigest(value string) bool {
	if len(value) != 64 {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil
}

// parseBackupManifest 校验清单格式、版本、创建时间、数据校验和及表级摘要格式。
func parseBackupManifest(raw []byte, expected map[string]bool) (backupManifest, error) {
	var manifest backupManifest
	if err := decodeStrictBackupJSON(raw, &manifest); err != nil {
		return manifest, backupInvalid("备份清单格式无效")
	}
	if manifest.Format != backupFormat || (manifest.Version != 1 && manifest.Version != backupVersion) {
		return manifest, backupInvalid("不支持此备份格式或版本")
	}
	if _, err := time.Parse(time.RFC3339, manifest.CreatedAt); err != nil {
		return manifest, backupInvalid("备份创建时间无效")
	}
	if !validHexDigest(manifest.DataSHA256) {
		return manifest, backupInvalid("备份数据校验和无效")
	}
	if len(manifest.Tables) != len(expected) {
		return manifest, backupInvalid("备份清单表范围不完整")
	}
	totalRows := 0
	for name := range expected {
		item, ok := manifest.Tables[name]
		if !ok {
			return manifest, backupInvalid("备份清单表范围不完整")
		}
		if item.Rows < 0 || item.Rows > maxBackupRows || !validHexDigest(item.SHA256) {
			return manifest, backupInvalid("备份清单行数或摘要无效")
		}
		totalRows += item.Rows
		if totalRows > maxBackupRows {
			return manifest, backupTooLarge("备份行数超过限制")
		}
	}
	return manifest, nil
}

// backupColumnTypes 返回单张备份表的规范列类型，用于拒绝类型错位或缺失字段。
func backupColumnTypes(table string) map[string]backupColumnKind {
	text := backupColumnKind{kind: "string"}
	nullableText := backupColumnKind{kind: "string", nullable: true}
	integer := backupColumnKind{kind: "int"}
	nullableInt := backupColumnKind{kind: "int", nullable: true}
	real := backupColumnKind{kind: "float"}
	nullableReal := backupColumnKind{kind: "float", nullable: true}
	switch table {
	case "assets":
		return map[string]backupColumnKind{
			"id": integer, "user_id": integer, "name": text, "category": text, "code": nullableText,
			"amount": integer, "quantity": nullableReal, "currency": text, "annual_rate": real,
			"investment_strategy": text, "investment_amount": nullableInt, "note": text,
			"created_at": text, "version": integer, "archived_at": nullableText, "due_date": text, "debt_rate": real,
		}
	case "income_settings":
		return map[string]backupColumnKind{
			"user_id": integer, "monthly_salary": integer, "monthly_savings": integer,
			"annual_bonus": integer, "updated_at": text, "compensation": text, "version": integer,
		}
	case "freedom_settings", "salary_settings":
		return map[string]backupColumnKind{"user_id": integer, "settings": text, "version": integer, "updated_at": text}
	case "salary_day_records":
		return map[string]backupColumnKind{
			"user_id": integer, "date": text, "day_status": text, "leave_start_minutes": integer,
			"leave_end_minutes": integer, "version": integer, "updated_at": text,
		}
	case "retirement_goal_items":
		return map[string]backupColumnKind{
			"id": integer, "user_id": integer, "name": text, "category": text,
			"amount": integer, "currency": text, "created_at": text, "version": integer,
		}
	case "asset_history":
		return map[string]backupColumnKind{
			"id": integer, "user_id": integer, "snapshot_date": text, "total_cny": integer,
			"trigger": text, "rate_date": nullableText, "created_at": text, "updated_at": text,
		}
	case "asset_daily_snapshots":
		return map[string]backupColumnKind{
			"user_id": integer, "asset_id": integer, "snapshot_date": text, "amount": integer,
			"quantity": real, "currency": text, "annual_rate": real, "price_date": text,
			"source": text, "fetched_at": text,
		}
	case "accounts":
		return map[string]backupColumnKind{
			"id": integer, "user_id": integer, "name": text, "kind": text, "institution": text,
			"version": integer, "archived_at": nullableText, "created_at": text,
		}
	case "asset_account_links":
		return map[string]backupColumnKind{
			"id": integer, "user_id": integer, "asset_id": integer, "account_id": integer,
			"created_at": text, "ended_at": text,
		}
	case "asset_observations":
		return map[string]backupColumnKind{
			"id": integer, "user_id": integer, "asset_id": integer, "source": text,
			"amount": integer, "currency": text, "quantity": nullableReal, "created_at": text,
		}
	case "change_sets":
		return map[string]backupColumnKind{
			"id": integer, "user_id": integer, "kind": text, "payload": text, "undo_of": integer, "created_at": text,
		}
	case "account_daily_balances":
		return map[string]backupColumnKind{
			"user_id": integer, "snapshot_date": text, "account_id": integer, "currency": text,
			"amount": integer, "total_cny": integer, "rate_date": text,
		}
	}
	return nil
}

// decodeBackupValue 按列类型严格解析 JSON 值，缺失字段或类型不符时拒绝恢复。
func decodeBackupValue(table, column string, raw json.RawMessage) (any, error) {
	types := backupColumnTypes(table)
	spec, ok := types[column]
	if !ok {
		return nil, backupInvalid("备份包含未知字段 " + column)
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, backupInvalid("备份字段为空 " + column)
	}
	if bytes.Equal(trimmed, []byte("null")) {
		if !spec.nullable {
			return nil, backupInvalid("备份字段不能为空 " + column)
		}
		return nil, nil
	}
	switch spec.kind {
	case "int":
		var value int64
		if err := json.Unmarshal(trimmed, &value); err != nil {
			return nil, backupInvalid("备份整数字段类型无效 " + column)
		}
		return value, nil
	case "float":
		var value float64
		if err := json.Unmarshal(trimmed, &value); err != nil {
			return nil, backupInvalid("备份数值字段类型无效 " + column)
		}
		return value, nil
	case "string":
		var value string
		if err := json.Unmarshal(trimmed, &value); err != nil {
			return nil, backupInvalid("备份文本字段类型无效 " + column)
		}
		return value, nil
	}
	return nil, backupInvalid("备份字段类型未知 " + column)
}

// validateBackupPrimaryKeys 检查恢复后同一用户内会冲突的主键和唯一键组合。
func validateBackupPrimaryKeys(table string, rows []map[string]any) error {
	seen := map[string]bool{}
	add := func(key string) error {
		if seen[key] {
			return backupInvalid("备份存在重复主键或唯一记录")
		}
		seen[key] = true
		return nil
	}
	switch table {
	case "income_settings", "freedom_settings", "salary_settings":
		if len(rows) > 1 {
			return backupInvalid("备份设置表只能包含一行")
		}
	case "salary_day_records":
		for _, row := range rows {
			if err := add(row["date"].(string)); err != nil {
				return err
			}
		}
	case "asset_history":
		for _, row := range rows {
			if err := add(row["snapshot_date"].(string)); err != nil {
				return err
			}
		}
	case "asset_daily_snapshots":
		for _, row := range rows {
			if err := add(fmt.Sprintf("%d|%s", row["asset_id"].(int64), row["snapshot_date"].(string))); err != nil {
				return err
			}
		}
	case "account_daily_balances":
		for _, row := range rows {
			if err := add(fmt.Sprintf("%s|%d|%s", row["snapshot_date"].(string), row["account_id"].(int64), row["currency"].(string))); err != nil {
				return err
			}
		}
	case "asset_account_links":
		for _, row := range rows {
			if row["ended_at"].(string) == "" {
				if err := add(fmt.Sprintf("%d", row["asset_id"].(int64))); err != nil {
					return err
				}
			}
		}
	case "accounts":
		names := map[string]bool{}
		for _, row := range rows {
			if row["archived_at"] == nil {
				name := strings.ToLower(strings.TrimSpace(row["name"].(string)))
				if names[name] {
					return backupInvalid("备份存在同名未归档账户")
				}
				names[name] = true
			}
		}
	case "change_sets":
		for _, row := range rows {
			undo := row["undo_of"].(int64)
			if undo < 0 {
				return backupInvalid("备份变更记录的撤销引用无效")
			}
			if undo > 0 {
				if err := add("undo:" + strconv.FormatInt(undo, 10)); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// parseBackupData 校验数据文件的表范围、逐表摘要和列类型，并返回规范化行。
func parseBackupData(raw []byte, manifest backupManifest, tables []database.UserBackupTable) (map[string][]map[string]any, error) {
	var data backupData
	if err := decodeStrictBackupJSON(raw, &data); err != nil {
		return nil, backupInvalid("备份数据文件格式无效")
	}
	if sha256Hex(raw) != strings.ToLower(manifest.DataSHA256) {
		return nil, backupInvalid("备份数据校验和不匹配")
	}
	expected := make(map[string]database.UserBackupTable, len(tables))
	for _, table := range tables {
		expected[table.Name] = table
	}
	if len(data.Tables) != len(expected) {
		return nil, backupInvalid("备份数据表范围不完整")
	}
	result := make(map[string][]map[string]any, len(tables))
	totalRows := 0
	for _, table := range tables {
		rawRows, ok := data.Tables[table.Name]
		if !ok || rawRows == nil {
			return nil, backupInvalid("备份数据缺少业务表 " + table.Name)
		}
		info := manifest.Tables[table.Name]
		if len(rawRows) != info.Rows {
			return nil, backupInvalid("备份表行数与清单不一致 " + table.Name)
		}
		legacy := table.Name == "assets" && manifest.Version == 1
		if legacy {
			table.Columns = table.Columns[:len(table.Columns)-2]
		}
		digest, err := backupTableDigest(table.Columns, rawRows)
		if err != nil || !strings.EqualFold(digest, info.SHA256) {
			return nil, backupInvalid("备份表校验和不匹配 " + table.Name)
		}
		normalized := make([]map[string]any, 0, len(rawRows))
		for _, rawRow := range rawRows {
			if len(rawRow) != len(table.Columns) {
				return nil, backupInvalid("备份表列不完整 " + table.Name)
			}
			row := make(map[string]any, len(table.Columns))
			for _, column := range table.Columns {
				valueRaw, exists := rawRow[column]
				if !exists {
					return nil, backupInvalid("备份表缺少列 " + column)
				}
				value, err := decodeBackupValue(table.Name, column, valueRaw)
				if err != nil {
					return nil, err
				}
				row[column] = value
			}
			if table.Name == "assets" {
				if legacy {
					row["due_date"] = ""
					row["debt_rate"] = float64(0)
				}
				if err := service.ValidateTerms(row["category"].(string), row["due_date"].(string), row["debt_rate"].(float64)); err != nil {
					return nil, backupInvalid("资产期限或借款利率无效")
				}
			}
			normalized = append(normalized, row)
		}
		if err := validateBackupPrimaryKeys(table.Name, normalized); err != nil {
			return nil, err
		}
		totalRows += len(normalized)
		if totalRows > maxBackupRows {
			return nil, backupTooLarge("备份行数超过限制")
		}
		result[table.Name] = normalized
	}
	return result, nil
}

// parseBackupArchive 解析并校验上传的完整备份 ZIP，返回可直接用于恢复计划的备份内容。
func parseBackupArchive(raw []byte) (*parsedBackup, error) {
	archive, err := unpackBackupZip(raw)
	if err != nil {
		return nil, err
	}
	tables := database.UserBackupTables()
	expected := make(map[string]bool, len(tables))
	for _, table := range tables {
		expected[table.Name] = true
	}
	manifest, err := parseBackupManifest(archive.manifest, expected)
	if err != nil {
		return nil, err
	}
	rows, err := parseBackupData(archive.data, manifest, tables)
	if err != nil {
		return nil, err
	}
	return &parsedBackup{manifest: manifest, tables: rows}, nil
}

// nextBackupGlobalID 返回某张全局自增表当前可安全使用的最小新编号。
func nextBackupGlobalID(tx *sql.Tx, table string) (int64, error) {
	var maxID int64
	if err := tx.QueryRow("SELECT COALESCE(MAX(id),0) FROM " + quoteBackupIdent(table)).Scan(&maxID); err != nil {
		return 0, err
	}
	var sequence int64
	err := tx.QueryRow("SELECT seq FROM sqlite_sequence WHERE name=?", table).Scan(&sequence)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	if sequence > maxID {
		maxID = sequence
	}
	return maxID + 1, nil
}

// allocateBackupIDs 为备份中的全局主键表统一分配不与现有数据冲突的新编号。
func allocateBackupIDs(tx *sql.Tx, parsed *parsedBackup) (map[string]map[int64]int64, map[string]int64, error) {
	mappings := make(map[string]map[int64]int64, len(backupGlobalIDTables))
	next := make(map[string]int64, len(backupGlobalIDTables))
	for _, table := range backupGlobalIDTables {
		oldIDs := make([]int64, 0, len(parsed.tables[table]))
		seen := map[int64]bool{}
		for _, row := range parsed.tables[table] {
			id, ok := row["id"].(int64)
			if !ok || id <= 0 {
				return nil, nil, backupInvalid("备份记录编号无效 " + table)
			}
			if seen[id] {
				return nil, nil, backupInvalid("备份记录编号重复 " + table)
			}
			seen[id] = true
			oldIDs = append(oldIDs, id)
		}
		base, err := nextBackupGlobalID(tx, table)
		if err != nil {
			return nil, nil, err
		}
		sort.Slice(oldIDs, func(i, j int) bool { return oldIDs[i] < oldIDs[j] })
		mapping := make(map[int64]int64, len(oldIDs))
		for index, oldID := range oldIDs {
			mapping[oldID] = base + int64(index)
		}
		mappings[table] = mapping
		next[table] = base + int64(len(oldIDs))
	}
	return mappings, next, nil
}

// assetID 将备份中的资产编号映射为本次恢复的新编号，引用不存在时拒绝恢复。
func (m *backupRemapper) assetID(old int64) (int64, error) {
	if old <= 0 {
		return 0, backupInvalid("变更记录引用了无效资产编号")
	}
	mapped, ok := m.ids["assets"][old]
	if !ok {
		return 0, backupInvalid("变更记录引用了不存在的资产")
	}
	return mapped, nil
}

// accountID 将备份中的账户编号或待分配零值映射为本次恢复的新编号。
func (m *backupRemapper) accountID(old int64) (int64, error) {
	if old == 0 {
		return 0, nil
	}
	if old < 0 {
		return 0, backupInvalid("变更记录引用了无效账户编号")
	}
	mapped, ok := m.ids["accounts"][old]
	if !ok {
		return 0, backupInvalid("变更记录引用了不存在的账户")
	}
	return mapped, nil
}

// changeID 将备份中的变更记录编号映射为本次恢复的新编号，零值保持未撤销状态。
func (m *backupRemapper) changeID(old int64) (int64, error) {
	if old == 0 {
		return 0, nil
	}
	if old < 0 {
		return 0, backupInvalid("变更记录引用了无效撤销编号")
	}
	mapped, ok := m.ids["change_sets"][old]
	if !ok {
		return 0, backupInvalid("变更记录引用了不存在的撤销目标")
	}
	return mapped, nil
}

// historicalID 为变更载荷中的历史归属或观测编号分配占位新编号，避免与现有记录冲突。
func (m *backupRemapper) historicalID(table string, old int64) (int64, error) {
	if old == 0 {
		return 0, nil
	}
	if old < 0 {
		return 0, backupInvalid("变更记录包含无效关联编号")
	}
	if mapped, ok := m.ids[table][old]; ok {
		return mapped, nil
	}
	if mapped, ok := m.synthetic[table][old]; ok {
		return mapped, nil
	}
	mapped := m.nextSynthetic[table]
	m.nextSynthetic[table] = mapped + 1
	m.synthetic[table][old] = mapped
	return mapped, nil
}

// rewriteChangePayload 使用业务结构重写变更载荷中的用户、资产、账户、归属、观测和撤销编号。
func (m *backupRemapper) rewriteChangePayload(oldID, newID, rowUndo int64, payload string) (string, int64, error) {
	var change service.ChangeSet
	if err := json.Unmarshal([]byte(payload), &change); err != nil {
		return "", 0, backupInvalid("变更记录载荷不是有效的 JSON")
	}
	payloadUndo := int64(0)
	if change.UndoOf != 0 {
		mapped, err := m.changeID(change.UndoOf)
		if err != nil {
			return "", 0, err
		}
		payloadUndo = mapped
	}
	if rowUndo != 0 && payloadUndo != 0 && rowUndo != payloadUndo {
		return "", 0, backupInvalid("变更记录撤销引用不一致")
	}
	if rowUndo == 0 {
		rowUndo = payloadUndo
	}
	change.ID = newID
	change.UndoOf = rowUndo
	for _, list := range []*[]service.AccountAsset{&change.Before, &change.After} {
		for index := range *list {
			item := &(*list)[index]
			assetID, err := m.assetID(item.ID)
			if err != nil {
				return "", 0, err
			}
			accountID, err := m.accountID(item.AccountID)
			if err != nil {
				return "", 0, err
			}
			linkID, err := m.historicalID("asset_account_links", item.LinkID)
			if err != nil {
				return "", 0, err
			}
			observationID, err := m.historicalID("asset_observations", item.Observation.ID)
			if err != nil {
				return "", 0, err
			}
			item.ID = assetID
			item.UserID = m.userID
			item.AccountID = accountID
			item.LinkID = linkID
			item.Observation.ID = observationID
		}
	}
	if change.Old != nil {
		id, err := m.accountID(change.Old.ID)
		if err != nil {
			return "", 0, err
		}
		change.Old.ID = id
	}
	if change.Account != nil {
		id, err := m.accountID(change.Account.ID)
		if err != nil {
			return "", 0, err
		}
		change.Account.ID = id
	}
	if change.Receipt != nil {
		if change.Receipt.AssetID != 0 {
			id, err := m.assetID(change.Receipt.AssetID)
			if err != nil {
				return "", 0, err
			}
			change.Receipt.AssetID = id
		}
		id, err := m.accountID(change.Receipt.AccountID)
		if err != nil {
			return "", 0, err
		}
		change.Receipt.AccountID = id
	}
	if change.Impact != nil && change.Impact.Accounts != nil {
		accounts := make(map[int64]int64, len(change.Impact.Accounts))
		for oldAccount, delta := range change.Impact.Accounts {
			id, err := m.accountID(oldAccount)
			if err != nil {
				return "", 0, err
			}
			accounts[id] += delta
		}
		change.Impact.Accounts = accounts
	}
	raw, err := json.Marshal(change)
	if err != nil {
		return "", 0, backupInvalid("无法重写变更记录载荷")
	}
	return string(raw), rowUndo, nil
}

// buildRestorePlan 生成恢复要写入的所有行，统一重映射全局编号、用户归属和变更载荷引用。
func buildRestorePlan(tx *sql.Tx, userID int64, parsed *parsedBackup) (map[string][]map[string]any, error) {
	mappings, next, err := allocateBackupIDs(tx, parsed)
	if err != nil {
		return nil, err
	}
	remapper := &backupRemapper{
		userID:        userID,
		ids:           mappings,
		synthetic:     map[string]map[int64]int64{"asset_account_links": {}, "asset_observations": {}},
		nextSynthetic: map[string]int64{"asset_account_links": next["asset_account_links"], "asset_observations": next["asset_observations"]},
	}
	result := make(map[string][]map[string]any, len(backupInsertOrder))
	globalSet := map[string]bool{}
	for _, table := range backupGlobalIDTables {
		globalSet[table] = true
	}
	for _, name := range backupInsertOrder {
		rows := parsed.tables[name]
		planned := make([]map[string]any, 0, len(rows))
		for _, original := range rows {
			row := make(map[string]any, len(original))
			for key, value := range original {
				row[key] = value
			}
			row["user_id"] = userID
			if globalSet[name] {
				oldID := row["id"].(int64)
				row["id"] = mappings[name][oldID]
			}
			switch name {
			case "asset_account_links":
				assetID, err := remapper.assetID(row["asset_id"].(int64))
				if err != nil {
					return nil, err
				}
				accountID, err := remapper.accountID(row["account_id"].(int64))
				if err != nil {
					return nil, err
				}
				row["asset_id"], row["account_id"] = assetID, accountID
			case "asset_observations", "asset_daily_snapshots":
				assetID, err := remapper.assetID(row["asset_id"].(int64))
				if err != nil {
					return nil, err
				}
				row["asset_id"] = assetID
			case "account_daily_balances":
				accountID, err := remapper.accountID(row["account_id"].(int64))
				if err != nil {
					return nil, err
				}
				row["account_id"] = accountID
			case "change_sets":
				oldID := original["id"].(int64)
				newID := row["id"].(int64)
				oldUndo := row["undo_of"].(int64)
				newUndo, err := remapper.changeID(oldUndo)
				if err != nil {
					return nil, err
				}
				payload, finalUndo, err := remapper.rewriteChangePayload(oldID, newID, newUndo, row["payload"].(string))
				if err != nil {
					return nil, err
				}
				row["payload"], row["undo_of"] = payload, finalUndo
			}
			planned = append(planned, row)
		}
		result[name] = planned
	}
	return result, nil
}

// backupCurrentCounts 统计当前用户各业务表的行数，供恢复预览和结果说明使用。
func backupCurrentCounts(ctx context.Context, tx *sql.Tx, userID int64, tables []database.UserBackupTable) (map[string]int, error) {
	counts := make(map[string]int, len(tables))
	for _, table := range tables {
		var count int
		if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM "+quoteBackupIdent(table.Name)+" WHERE user_id=?", userID).Scan(&count); err != nil {
			return nil, err
		}
		counts[table.Name] = count
	}
	return counts, nil
}

// replaceBackupRows 在事务中清空当前用户业务数据并按父表优先顺序写入恢复行。
func replaceBackupRows(ctx context.Context, tx *sql.Tx, userID int64, rows map[string][]map[string]any, tables map[string]database.UserBackupTable) error {
	for _, name := range backupDeleteOrder {
		// 清理后再分配编号，避免自增表因旧编号被释放而复用历史记录 ID。
		if _, err := tx.ExecContext(ctx, "DELETE FROM "+quoteBackupIdent(name)+" WHERE user_id=?", userID); err != nil {
			return err
		}
	}
	for _, name := range backupInsertOrder {
		table, ok := tables[name]
		if !ok {
			return fmt.Errorf("missing backup table %s", name)
		}
		placeholders := strings.TrimRight(strings.Repeat("?,", len(table.Columns)), ",")
		columns := make([]string, len(table.Columns))
		for i, column := range table.Columns {
			columns[i] = quoteBackupIdent(column)
		}
		query := "INSERT INTO " + quoteBackupIdent(name) + " (" + strings.Join(columns, ",") + ") VALUES (" + placeholders + ")"
		for _, row := range rows[name] {
			args := make([]any, len(table.Columns))
			for i, column := range table.Columns {
				value, ok := row[column]
				if !ok {
					return fmt.Errorf("missing backup column %s.%s", name, column)
				}
				args[i] = value
			}
			if _, err := tx.ExecContext(ctx, query, args...); err != nil {
				return err
			}
		}
	}
	return nil
}

// readBackupUpload 读取受大小限制的上传归档并返回原始字节。
func readBackupUpload(w http.ResponseWriter, r *http.Request) ([]byte, error) {
	defer r.Body.Close()
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBackupArchiveBytes))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return nil, backupTooLarge("备份文件不能超过 64 MiB")
		}
		return nil, badRequest("无法读取备份文件")
	}
	if len(raw) == 0 {
		return nil, backupInvalid("请选择有效的备份文件")
	}
	return raw, nil
}

// backupRestore 处理完整备份预览和恢复，非预览请求通过账本事务保证幂等与原子提交。
func (a *app) backupRestore(w http.ResponseWriter, r *http.Request) {
	u := a.need(w, r)
	if u == nil {
		return
	}
	if r.Method != http.MethodPost {
		apiError(w, http.StatusMethodNotAllowed, "method_not_allowed", "方法不允许")
		return
	}
	dry := r.URL.Query().Get("dryRun")
	if dry != "" && dry != "true" && dry != "false" {
		writeAPIError(w, badRequest("dryRun 必须为 true 或 false"))
		return
	}
	key := r.Header.Get("Idempotency-Key")
	if len(key) > 128 || strings.TrimSpace(key) != key {
		writeAPIError(w, badRequest("无效请求编号"))
		return
	}
	if dry != "true" && key == "" {
		writeAPIError(w, badRequest("写请求需要 Idempotency-Key"))
		return
	}
	raw, err := readBackupUpload(w, r)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	parsed, err := parseBackupArchive(raw)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	options := service.MutationOptions{
		UserID:      u.ID,
		Operation:   r.Method + " " + r.URL.Path,
		Key:         key,
		Fingerprint: sha256Hex([]byte(r.Method + "\n" + r.URL.Path + "\n" + r.URL.Query().Encode() + "\n" + sha256Hex(raw))),
		DryRun:      dry == "true",
	}
	a.mutate(w, r, options, func(tx *sql.Tx) (service.MutationResult, error) {
		tables := database.UserBackupTables()
		tableMap := backupTablesByName(tables)
		current, err := backupCurrentCounts(r.Context(), tx, u.ID, tables)
		if err != nil {
			return service.MutationResult{}, err
		}
		rows, err := buildRestorePlan(tx, u.ID, parsed)
		if err != nil {
			return service.MutationResult{}, err
		}
		if err = replaceBackupRows(r.Context(), tx, u.ID, rows, tableMap); err != nil {
			return service.MutationResult{}, backupInvalid("备份数据无法写入当前账本，请检查记录是否完整")
		}
		backupRows := make(map[string]int, len(parsed.manifest.Tables))
		for name, item := range parsed.manifest.Tables {
			backupRows[name] = item.Rows
		}
		result := map[string]any{
			"ok":       true,
			"dryRun":   options.DryRun,
			"restored": !options.DryRun,
			"backup": map[string]any{
				"format":    parsed.manifest.Format,
				"version":   parsed.manifest.Version,
				"createdAt": parsed.manifest.CreatedAt,
				"rows":      backupRows,
			},
			"current":  current,
			"excluded": backupExcludedTables,
		}
		return mutationJSON(http.StatusOK, result)
	})
}
