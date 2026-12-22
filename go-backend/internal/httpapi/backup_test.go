// 用户级完整备份测试：覆盖归档格式、导出范围、恢复重映射、幂等与异常归档拒绝。

package httpapi

import (
	"archive/zip"
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"assetstar-go/internal/database"
)

// backupRequest 构造带 Cookie、令牌、原始请求体和幂等键的备份接口请求。
func backupRequest(h http.Handler, cookie *http.Cookie, token, method, path string, payload []byte, key string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, bytes.NewReader(payload))
	if cookie != nil {
		r.AddCookie(cookie)
	}
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	if key != "" {
		r.Header.Set("Idempotency-Key", key)
	}
	if payload != nil {
		r.Header.Set("Content-Type", "application/zip")
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

// backupZipFiles 读取备份 ZIP 中的全部文件内容，供格式和篡改测试使用。
func backupZipFiles(t *testing.T, raw []byte) (map[string][]byte, []string) {
	t.Helper()
	reader, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		t.Fatal(err)
	}
	files := map[string][]byte{}
	names := []string{}
	for _, file := range reader.File {
		entry, err := file.Open()
		if err != nil {
			t.Fatal(err)
		}
		content, err := io.ReadAll(entry)
		entry.Close()
		if err != nil {
			t.Fatal(err)
		}
		files[file.Name] = append([]byte(nil), content...)
		names = append(names, file.Name)
	}
	return files, names
}

// packBackupFiles 将清单和数据文件重新打包为标准备份 ZIP。
func packBackupFiles(t *testing.T, manifestRaw, dataRaw []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	writer := zip.NewWriter(&buf)
	for _, file := range []struct {
		name string
		data []byte
	}{{backupManifestName, manifestRaw}, {backupDataName, dataRaw}} {
		entry, err := writer.Create(file.name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = entry.Write(file.data); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// rehashBackup 按当前数据内容重新计算表级和数据摘要，生成可通过格式校验的篡改归档。
func rehashBackup(t *testing.T, manifest backupManifest, data backupData) []byte {
	t.Helper()
	tables := database.UserBackupTables()
	for _, table := range tables {
		rows, ok := data.Tables[table.Name]
		if !ok {
			continue
		}
		if manifest.Version == 1 && table.Name == "assets" {
			table.Columns = table.Columns[:len(table.Columns)-2]
		}
		digest, err := backupTableDigest(table.Columns, rows)
		if err != nil {
			t.Fatal(err)
		}
		manifest.Tables[table.Name] = backupManifestTable{Rows: len(rows), SHA256: digest}
	}
	dataRaw, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	manifest.DataSHA256 = sha256Hex(dataRaw)
	manifestRaw, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	return packBackupFiles(t, manifestRaw, dataRaw)
}

// rawBackupRow 将测试对象编码为备份表使用的原始 JSON 行。
func rawBackupRow(t *testing.T, values map[string]any) map[string]json.RawMessage {
	t.Helper()
	row := map[string]json.RawMessage{}
	for key, value := range values {
		raw, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		row[key] = raw
	}
	return row
}

// seedBackupLedger 向测试库写入两份相互冲突编号的完整业务数据，用于备份和重映射测试。
func seedBackupLedger(t *testing.T, db *sql.DB) {
	t.Helper()
	queries := []string{
		`INSERT INTO assets(id,user_id,name,category,code,amount,quantity,currency,annual_rate,investment_strategy,investment_amount,note,version,archived_at,created_at) VALUES
		 (1,1,'招商存款','deposit',NULL,12345,NULL,'CNY',2,'none',NULL,'流动',3,NULL,'2026-10-01 09:00:00'),
		 (2,1,'旧仓','stock','USQQQ',5000,2,'USD',8,'none',NULL,'归档',2,'2026-10-05 09:00:00','2026-10-01 09:00:00'),
		 (100,2,'他人资产','deposit',NULL,9999,NULL,'CNY',0,'none',NULL,'隔离',1,NULL,'2026-10-01 09:00:00')`,
		`INSERT INTO accounts(id,user_id,name,kind,institution,version,archived_at,created_at) VALUES
		 (1,1,'主账户','bank','招商银行',2,NULL,'2026-10-01 09:00:00'),
		 (2,1,'旧账户','broker','旧券商',1,'2026-10-06 09:00:00','2026-10-01 09:00:00'),
		 (200,2,'他人账户','wallet','他人钱包',1,NULL,'2026-10-01 09:00:00')`,
		`INSERT INTO asset_account_links(id,user_id,asset_id,account_id,created_at,ended_at) VALUES
		 (10,1,1,1,'2026-10-01 09:00:00',''),
		 (11,1,2,2,'2026-10-01 09:00:00','2026-10-05 09:00:00'),
		 (12,1,2,0,'2026-10-05 09:00:00',''),
		 (100,2,100,200,'2026-10-01 09:00:00','')`,
		`INSERT INTO asset_observations(id,user_id,asset_id,source,amount,currency,quantity,created_at) VALUES
		 (20,1,1,'manual',12345,'CNY',NULL,'2026-10-02 09:00:00'),
		 (21,1,2,'pending',5000,'USD',2,'2026-10-02 09:00:00'),
		 (100,2,100,'manual',9999,'CNY',NULL,'2026-10-02 09:00:00')`,
		`INSERT INTO asset_daily_snapshots(user_id,asset_id,snapshot_date,amount,quantity,currency,annual_rate,price_date,source,fetched_at) VALUES
		 (1,1,'2026-10-02',12345,0,'CNY',2,'2026-10-02','manual','2026-10-02 09:00:00'),
		 (1,2,'2026-10-02',5000,2,'USD',8,'2026-10-02','manual','2026-10-02 09:00:00'),
		 (2,100,'2026-10-02',9999,0,'CNY',0,'2026-10-02','manual','2026-10-02 09:00:00')`,
		`INSERT INTO asset_history(id,user_id,snapshot_date,total_cny,trigger,rate_date,created_at,updated_at) VALUES
		 (30,1,'2026-10-02',78000,'manual','2026-10-02','2026-10-02 09:00:00','2026-10-02 09:00:00'),
		 (31,2,'2026-10-02',9999,'manual','2026-10-02','2026-10-02 09:00:00','2026-10-02 09:00:00')`,
		`INSERT INTO income_settings(user_id,monthly_salary,monthly_savings,annual_bonus,compensation,version,updated_at) VALUES
		 (1,123456,50000,1000000,'{"rates":[],"bonuses":[],"options":[]}',2,'2026-10-02 09:00:00'),
		 (2,88800,10000,0,'{}',1,'2026-10-02 09:00:00')`,
		`INSERT INTO freedom_settings(user_id,settings,version,updated_at) VALUES
		 (1,'{"target_cny":1000000}',3,'2026-10-02 09:00:00'),(2,'{}',1,'2026-10-02 09:00:00')`,
		`INSERT INTO salary_settings(user_id,settings,version,updated_at) VALUES
		 (1,'{"payday":10,"workdays":[1,2,3,4,5]}',4,'2026-10-02 09:00:00'),(2,'{}',1,'2026-10-02 09:00:00')`,
		`INSERT INTO salary_day_records(user_id,date,day_status,leave_start_minutes,leave_end_minutes,version,updated_at) VALUES
		 (1,'2026-10-02','personal_leave_part',540,600,2,'2026-10-02 09:00:00'),(2,'2026-10-02','off',0,0,1,'2026-10-02 09:00:00')`,
		`INSERT INTO retirement_goal_items(id,user_id,name,category,amount,currency,version,created_at) VALUES
		 (40,1,'退休目标','cash',500000,'CNY',2,'2026-10-01 09:00:00'),(41,2,'他人目标','cash',10000,'CNY',1,'2026-10-01 09:00:00')`,
		`INSERT INTO account_daily_balances(user_id,snapshot_date,account_id,currency,amount,total_cny,rate_date) VALUES
		 (1,'2026-10-02',1,'CNY',12345,12345,'2026-10-02'),
		 (1,'2026-10-02',0,'CNY',100,100,'2026-10-02'),
		 (1,'2026-10-02',2,'USD',5000,35000,'2026-10-02'),
		 (2,'2026-10-02',200,'CNY',9999,9999,'2026-10-02')`,
	}
	for _, query := range queries {
		if _, err := db.Exec(query); err != nil {
			t.Fatal(err)
		}
	}
	payload50 := map[string]any{
		"id": 50, "kind": "balance", "undo_of": 0, "date": "2026-10-02",
		"before": []map[string]any{{
			"id": 1, "user_id": 1, "name": "招商存款", "category": "deposit", "amount": 12345,
			"currency": "CNY", "account_id": 1, "link_id": 10,
			"observation": map[string]any{"id": 20, "source": "manual", "amount": 12345, "currency": "CNY", "date": ""},
		}},
		"after": []map[string]any{{
			"id": 1, "user_id": 1, "name": "招商存款", "category": "deposit", "amount": 12345,
			"currency": "CNY", "account_id": 2, "link_id": 11,
			"observation": map[string]any{"id": 21, "source": "manual", "amount": 12345, "currency": "CNY", "date": ""},
		}},
		"old":     map[string]any{"id": 1, "name": "主账户", "kind": "bank", "institution": "招商银行", "version": 2, "archive": false},
		"account": map[string]any{"id": 2, "name": "旧账户", "kind": "broker", "institution": "旧券商", "version": 1, "archive": true},
		"receipt": map[string]any{
			"asset_id": 1, "account_id": 1, "actual": 100000, "received": "2026-10-02", "credit": true,
			"slip": map[string]any{"date": "2026-10-02", "amount": 100000, "currency": "CNY", "kind": "salary", "name": "十月工资", "month": "2026-10"},
		},
		"impact": map[string]any{"complete": true, "delta": 123, "accounts": map[string]any{"0": 10, "1": 20, "2": -30}},
	}
	payload51 := map[string]any{
		"id": 51, "kind": "balance", "undo_of": 50, "date": "2026-10-02",
		"before": []map[string]any{{
			"id": 1, "user_id": 1, "name": "招商存款", "category": "deposit", "amount": 12345,
			"currency": "CNY", "account_id": 1, "link_id": 999,
			"observation": map[string]any{"id": 888, "source": "manual", "amount": 12345, "currency": "CNY", "date": ""},
		}},
		"after": []map[string]any{{
			"id": 2, "user_id": 1, "name": "旧仓", "category": "stock", "amount": 5000,
			"currency": "USD", "account_id": 0, "link_id": 12,
			"observation": map[string]any{"id": 21, "source": "manual", "amount": 5000, "currency": "USD", "date": ""},
		}},
	}
	for _, item := range []struct {
		id, undo int64
		payload  map[string]any
	}{{50, 0, payload50}, {51, 50, payload51}} {
		raw, err := json.Marshal(item.payload)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`INSERT INTO change_sets(id,user_id,kind,payload,undo_of,created_at) VALUES(?,?,?,?,?,?)`, item.id, 1, "balance", string(raw), item.undo, "2026-10-02 09:00:00"); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.Exec(`INSERT INTO change_sets(id,user_id,kind,payload,undo_of,created_at) VALUES(100,2,'edit','{}',0,'2026-10-02 09:00:00')`); err != nil {
		t.Fatal(err)
	}
}

// TestExportExtendedDatasets 验证新增设置、薪资、历史和账户余额导出的隔离、金额单位与日期过滤。
func TestExportExtendedDatasets(t *testing.T) {
	db, h, c := apiFixture(t)
	seedBackupLedger(t, db)
	cases := []struct {
		dataset string
		want    []string
		reject  []string
	}{
		{"account_list", []string{"主账户", "旧账户", "招商银行"}, []string{"他人账户"}},
		{"income", []string{"1234.56", "500.00", "10000.00", "options"}, []string{"888.00"}},
		{"retirement", []string{"退休目标", "5000.00", "CNY"}, []string{"他人目标"}},
		{"freedom", []string{"1000000"}, []string{"{}"}},
		{"salary_settings", []string{"workdays"}, []string{}},
		{"salary_days", []string{"personal_leave_part", "540", "2026-10-02"}, []string{"2026-10-01"}},
		{"history", []string{"780.00", "manual", "2026-10-02"}, []string{"99.99"}},
		{"account_daily_balances", []string{"主账户", "待分配", "123.45", "350.00", "旧账户"}, []string{"他人账户"}},
	}
	for _, tc := range cases {
		w := exportRequest(h, c, "", "GET", "/api/export?datasets="+tc.dataset+"&from=2026-10-02&to=2026-10-02")
		if w.Code != 200 {
			t.Fatalf("%s: status %d %s", tc.dataset, w.Code, w.Body.String())
		}
		body := w.Body.String()
		for _, value := range tc.want {
			if !strings.Contains(body, value) {
				t.Fatalf("%s missing %q in %q", tc.dataset, value, body)
			}
		}
		for _, value := range tc.reject {
			if strings.Contains(body, value) {
				t.Fatalf("%s leaked %q in %q", tc.dataset, value, body)
			}
		}
	}
	w := exportRequest(h, c, "", "GET", "/api/export?datasets=history&from=2026-10-03&to=2026-10-02")
	if w.Code != 400 {
		t.Fatalf("invalid range: %d", w.Code)
	}
}

// TestBackupDownloadAndRestoreRoundTrip 验证下载备份、预览、恢复、ID 重映射、载荷改写与幂等重放。
func TestBackupDownloadAndRestoreRoundTrip(t *testing.T) {
	db, h, c := apiFixture(t)
	seedBackupLedger(t, db)
	readToken := issueToken(t, h, c, "read")
	w := exportRequest(h, nil, readToken, "GET", "/api/backup")
	if w.Code != 200 {
		t.Fatalf("download status %d: %s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Header().Get("Content-Type"), "application/zip") || !strings.Contains(w.Header().Get("Content-Disposition"), "assetstar-backup-") {
		t.Fatal(w.Header())
	}
	archive := append([]byte(nil), w.Body.Bytes()...)
	files, entryNames := backupZipFiles(t, archive)
	if len(entryNames) != 2 || files[backupManifestName] == nil || files[backupDataName] == nil {
		t.Fatalf("unexpected entries %v", entryNames)
	}
	var manifest backupManifest
	if err := json.Unmarshal(files[backupManifestName], &manifest); err != nil {
		t.Fatal(err)
	}
	if manifest.Format != backupFormat || manifest.Version != backupVersion || len(manifest.Tables) != len(database.UserBackupTables()) {
		t.Fatalf("bad manifest: %+v", manifest)
	}
	for _, excluded := range backupExcludedTables {
		if _, ok := manifest.Tables[excluded]; ok {
			t.Fatalf("excluded table present: %s", excluded)
		}
	}
	if manifest.Tables["assets"].Rows != 2 || manifest.Tables["accounts"].Rows != 2 || manifest.Tables["change_sets"].Rows != 2 {
		t.Fatal(manifest.Tables)
	}
	if manifest.DataSHA256 != sha256Hex(files[backupDataName]) {
		t.Fatal("backup data digest mismatch")
	}
	if strings.Contains(string(files[backupDataName]), "他人") {
		t.Fatal("backup leaked another user")
	}

	for _, query := range []string{
		`DELETE FROM asset_history WHERE user_id=1`,
		`UPDATE income_settings SET monthly_salary=999 WHERE user_id=1`,
		`INSERT INTO assets(id,user_id,name,category,amount,currency,version) VALUES(500,1,'恢复前改动','deposit',100,'CNY',1)`,
	} {
		if _, err := db.Exec(query); err != nil {
			t.Fatal(err)
		}
	}
	dry := backupRequest(h, c, "", "POST", "/api/backup/restore?dryRun=true", archive, "")
	if dry.Code != 200 {
		t.Fatalf("dry-run status %d: %s", dry.Code, dry.Body.String())
	}
	var dryResult map[string]any
	if err := json.Unmarshal(dry.Body.Bytes(), &dryResult); err != nil {
		t.Fatal(err)
	}
	if dryResult["dryRun"] != true || dryResult["restored"] != false {
		t.Fatalf("dry-run result: %v", dryResult)
	}
	if _, ok := dryResult["excluded"]; !ok {
		t.Fatal("missing excluded list")
	}
	var still int
	db.QueryRow(`SELECT COUNT(*) FROM assets WHERE user_id=1`).Scan(&still)
	if still != 3 {
		t.Fatalf("dry-run changed assets: %d", still)
	}

	var maxAsset, maxAccount, maxLink, maxObs, maxChange int64
	_ = db.QueryRow(`SELECT COALESCE(MAX(id),0) FROM assets`).Scan(&maxAsset)
	_ = db.QueryRow(`SELECT COALESCE(MAX(id),0) FROM accounts`).Scan(&maxAccount)
	_ = db.QueryRow(`SELECT COALESCE(MAX(id),0) FROM asset_account_links`).Scan(&maxLink)
	_ = db.QueryRow(`SELECT COALESCE(MAX(id),0) FROM asset_observations`).Scan(&maxObs)
	_ = db.QueryRow(`SELECT COALESCE(MAX(id),0) FROM change_sets`).Scan(&maxChange)

	restored := backupRequest(h, c, "", "POST", "/api/backup/restore", archive, "restore-roundtrip")
	if restored.Code != 200 {
		t.Fatalf("restore status %d: %s", restored.Code, restored.Body.String())
	}
	var result map[string]any
	if err := json.Unmarshal(restored.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result["dryRun"] != false || result["restored"] != true {
		t.Fatal(result)
	}
	if current, ok := result["current"].(map[string]any); !ok || current["assets"].(float64) != 3 {
		t.Fatalf("current counts: %v", result["current"])
	}
	replay := backupRequest(h, c, "", "POST", "/api/backup/restore", archive, "restore-roundtrip")
	if replay.Code != 200 || replay.Body.String() != restored.Body.String() {
		t.Fatalf("idempotent replay mismatch: %d %s vs %s", replay.Code, replay.Body.String(), restored.Body.String())
	}

	var names []string
	rows, err := db.Query(`SELECT name FROM assets WHERE user_id=1 ORDER BY id`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var name string
		if err = rows.Scan(&name); err != nil {
			t.Fatal(err)
		}
		names = append(names, name)
	}
	rows.Close()
	if len(names) != 2 || names[0] != "招商存款" || names[1] != "旧仓" {
		t.Fatalf("restored assets %v", names)
	}
	var newAssetID, newAccountID, newLinkID, newObsID, newChangeID int64
	_ = db.QueryRow(`SELECT id FROM assets WHERE user_id=1 AND name='招商存款'`).Scan(&newAssetID)
	_ = db.QueryRow(`SELECT id FROM accounts WHERE user_id=1 AND name='主账户'`).Scan(&newAccountID)
	_ = db.QueryRow(`SELECT id FROM asset_account_links WHERE user_id=1 AND asset_id=? AND ended_at=''`, newAssetID).Scan(&newLinkID)
	_ = db.QueryRow(`SELECT id FROM asset_observations WHERE user_id=1 AND asset_id=? ORDER BY id DESC LIMIT 1`, newAssetID).Scan(&newObsID)
	if newAssetID <= maxAsset || newAccountID <= maxAccount || newLinkID <= maxLink || newObsID <= maxObs {
		t.Fatalf("ids were not remapped: asset=%d/%d account=%d/%d link=%d/%d obs=%d/%d", newAssetID, maxAsset, newAccountID, maxAccount, newLinkID, maxLink, newObsID, maxObs)
	}
	var otherName string
	db.QueryRow(`SELECT name FROM assets WHERE id=100`).Scan(&otherName)
	if otherName != "他人资产" {
		t.Fatalf("other user changed: %q", otherName)
	}
	var salary int64
	db.QueryRow(`SELECT monthly_salary FROM income_settings WHERE user_id=1`).Scan(&salary)
	if salary != 123456 {
		t.Fatalf("income not restored: %d", salary)
	}
	var historyTotal int64
	db.QueryRow(`SELECT total_cny FROM asset_history WHERE user_id=1 AND snapshot_date='2026-10-02'`).Scan(&historyTotal)
	if historyTotal != 78000 {
		t.Fatalf("history not restored: %d", historyTotal)
	}

	var newChange50, undoOf51 int64
	var payload50, payload51 string
	_ = db.QueryRow(`SELECT id,payload FROM change_sets WHERE user_id=1 AND undo_of=0 ORDER BY id LIMIT 1`).Scan(&newChange50, &payload50)
	_ = db.QueryRow(`SELECT id,payload,undo_of FROM change_sets WHERE user_id=1 AND undo_of>0`).Scan(&newChangeID, &payload51, &undoOf51)
	if newChange50 <= maxChange || newChangeID <= maxChange || undoOf51 != newChange50 {
		t.Fatalf("change ids not remapped: old=%d new=%d undo=%d", newChange50, newChangeID, undoOf51)
	}
	var change50, change51 serviceChangeTest
	if err := json.Unmarshal([]byte(payload50), &change50); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(payload51), &change51); err != nil {
		t.Fatal(err)
	}
	if change50.ID != newChange50 || change50.Before[0].ID != newAssetID || change50.Before[0].UserID != 1 || change50.Before[0].AccountID != newAccountID || change50.Before[0].LinkID != newLinkID || change50.Before[0].Observation.ID != newObsID {
		t.Fatalf("payload50 ids: %+v", change50)
	}
	if change50.Receipt != nil && (change50.Receipt.AssetID != newAssetID || change50.Receipt.AccountID != newAccountID) {
		t.Fatalf("receipt ids: %+v", change50.Receipt)
	}
	if change50.Impact == nil || change50.Impact.Accounts[0] != 10 || change50.Impact.Accounts[newAccountID] != 20 {
		t.Fatalf("impact ids: %+v", change50.Impact)
	}
	if change51.ID != newChangeID || change51.UndoOf != newChange50 || change51.Before[0].LinkID <= maxLink || change51.Before[0].Observation.ID <= maxObs {
		t.Fatalf("payload51 ids: %+v", change51)
	}

	var originalData backupData
	if err := json.Unmarshal(files[backupDataName], &originalData); err != nil {
		t.Fatal(err)
	}
	changedData := backupData{Tables: map[string][]map[string]json.RawMessage{}}
	for name, rows := range originalData.Tables {
		changedData.Tables[name] = append([]map[string]json.RawMessage(nil), rows...)
	}
	firstRow := map[string]any{}
	for key, raw := range changedData.Tables["assets"][0] {
		var value any
		json.Unmarshal(raw, &value)
		firstRow[key] = value
	}
	firstRow["note"] = "内容不同的合法备份"
	changedData.Tables["assets"][0] = rawBackupRow(t, firstRow)
	conflict := backupRequest(h, c, "", "POST", "/api/backup/restore", rehashBackup(t, manifest, changedData), "restore-roundtrip")
	if conflict.Code != 409 {
		t.Fatalf("idempotency conflict status %d: %s", conflict.Code, conflict.Body.String())
	}
	writeToken := issueToken(t, h, c, "write")
	readRestore := backupRequest(h, nil, readToken, "POST", "/api/backup/restore?dryRun=true", archive, "")
	if readRestore.Code != 403 {
		t.Fatalf("read token restore status %d", readRestore.Code)
	}
	noKey := backupRequest(h, nil, writeToken, "POST", "/api/backup/restore", archive, "")
	if noKey.Code != 400 {
		t.Fatalf("missing key status %d: %s", noKey.Code, noKey.Body.String())
	}
	writeDownload := exportRequest(h, nil, writeToken, "GET", "/api/backup")
	if writeDownload.Code != 200 || len(writeDownload.Body.Bytes()) == 0 {
		t.Fatalf("write token download status %d", writeDownload.Code)
	}
}

// serviceChangeTest 仅包含测试断言所需的变更载荷字段，避免依赖内部响应结构。
type serviceChangeTest struct {
	ID     int64 `json:"id"`
	UndoOf int64 `json:"undo_of"`
	Before []struct {
		ID          int64 `json:"id"`
		UserID      int64 `json:"user_id"`
		AccountID   int64 `json:"account_id"`
		LinkID      int64 `json:"link_id"`
		Observation struct {
			ID int64 `json:"id"`
		} `json:"observation"`
	} `json:"before"`
	Receipt *struct {
		AssetID   int64 `json:"asset_id"`
		AccountID int64 `json:"account_id"`
	} `json:"receipt"`
	Impact *struct {
		Accounts map[int64]int64 `json:"accounts"`
	} `json:"impact"`
}

// TestBackupRejectsInvalidArchives 验证损坏、越界、类型错误和引用错误的归档都会回滚且不改动账本。
func TestBackupRejectsInvalidArchives(t *testing.T) {
	db, h, c := apiFixture(t)
	seedBackupLedger(t, db)
	w := exportRequest(h, c, "", "GET", "/api/backup")
	files, _ := backupZipFiles(t, w.Body.Bytes())
	var manifest backupManifest
	if err := json.Unmarshal(files[backupManifestName], &manifest); err != nil {
		t.Fatal(err)
	}
	var data backupData
	if err := json.Unmarshal(files[backupDataName], &data); err != nil {
		t.Fatal(err)
	}
	baseRows := func() backupData {
		copyData := backupData{Tables: map[string][]map[string]json.RawMessage{}}
		for name, rows := range data.Tables {
			copyData.Tables[name] = append([]map[string]json.RawMessage(nil), rows...)
		}
		return copyData
	}
	checkInvalid := func(name string, archive []byte, want int) {
		t.Helper()
		w := backupRequest(h, c, "", "POST", "/api/backup/restore?dryRun=true", archive, "")
		if w.Code != want {
			t.Fatalf("%s: got %d want %d: %s", name, w.Code, want, w.Body.String())
		}
	}
	var before int
	db.QueryRow(`SELECT COUNT(*) FROM assets WHERE user_id=1`).Scan(&before)
	checkInvalid("not zip", []byte("not a zip"), 400)
	checkInvalid("empty", nil, 400)
	checkInvalid("wrong data digest", packBackupFiles(t, files[backupManifestName], append(append([]byte(nil), files[backupDataName]...), ' ')), 400)
	unknownArchive := func() []byte {
		var buf bytes.Buffer
		writer := zip.NewWriter(&buf)
		entry, _ := writer.Create("extra.txt")
		entry.Write([]byte("x"))
		manifestEntry, _ := writer.Create(backupManifestName)
		manifestEntry.Write(files[backupManifestName])
		dataEntry, _ := writer.Create(backupDataName)
		dataEntry.Write(files[backupDataName])
		writer.Close()
		return buf.Bytes()
	}()
	checkInvalid("unknown entry", unknownArchive, 400)

	missing := baseRows()
	delete(missing.Tables, "accounts")
	checkInvalid("missing table", rehashBackup(t, manifest, missing), 400)

	extraColumn := baseRows()
	row := rawBackupRow(t, map[string]any{"id": 1})
	for key, value := range extraColumn.Tables["assets"][0] {
		row[key] = value
	}
	row["extra"] = json.RawMessage(`1`)
	extraColumn.Tables["assets"][0] = row
	checkInvalid("extra column", rehashBackup(t, manifest, extraColumn), 400)

	badType := baseRows()
	badRow := map[string]any{}
	for key, raw := range badType.Tables["assets"][0] {
		var value any
		json.Unmarshal(raw, &value)
		badRow[key] = value
	}
	badRow["amount"] = "123.45"
	badType.Tables["assets"][0] = rawBackupRow(t, badRow)
	checkInvalid("bad type", rehashBackup(t, manifest, badType), 400)

	badRef := baseRows()
	for index, raw := range badRef.Tables["asset_account_links"] {
		row := map[string]any{}
		for key, item := range raw {
			var value any
			json.Unmarshal(item, &value)
			row[key] = value
		}
		if row["asset_id"].(float64) == 1 {
			row["asset_id"] = 9999
		}
		badRef.Tables["asset_account_links"][index] = rawBackupRow(t, row)
	}
	checkInvalid("missing asset reference", rehashBackup(t, manifest, badRef), 400)

	badUndo := baseRows()
	for index, raw := range badUndo.Tables["change_sets"] {
		row := map[string]any{}
		for key, item := range raw {
			var value any
			json.Unmarshal(item, &value)
			row[key] = value
		}
		if row["undo_of"].(float64) == 50 {
			row["undo_of"] = 9999
			payload := map[string]any{}
			json.Unmarshal([]byte(row["payload"].(string)), &payload)
			payload["undo_of"] = 9999
			encoded, _ := json.Marshal(payload)
			row["payload"] = string(encoded)
		}
		badUndo.Tables["change_sets"][index] = rawBackupRow(t, row)
	}
	checkInvalid("missing undo target", rehashBackup(t, manifest, badUndo), 400)

	badName := baseRows()
	for index, raw := range badName.Tables["accounts"] {
		row := map[string]any{}
		for key, item := range raw {
			var value any
			json.Unmarshal(item, &value)
			row[key] = value
		}
		if row["id"].(float64) == 2 {
			row["name"] = "主账户"
			row["archived_at"] = nil
		}
		badName.Tables["accounts"][index] = rawBackupRow(t, row)
	}
	checkInvalid("duplicate active account", rehashBackup(t, manifest, badName), 400)

	var after int
	db.QueryRow(`SELECT COUNT(*) FROM assets WHERE user_id=1`).Scan(&after)
	if after != before {
		t.Fatalf("invalid restore changed data: %d -> %d", before, after)
	}
}

// TestBackupRestoreRollbackAndOutboxCapture 验证恢复中途失败时完整回滚，并保留可选 MySQL 备份捕获。
func TestBackupRestoreRollbackAndOutboxCapture(t *testing.T) {
	db, h, c := apiFixture(t)
	seedBackupLedger(t, db)
	if _, err := database.EnableBackup(context.Background(), db); err != nil {
		t.Fatal(err)
	}
	w := exportRequest(h, c, "", "GET", "/api/backup")
	archive := append([]byte(nil), w.Body.Bytes()...)
	var maxSequence int64
	db.QueryRow(`SELECT COALESCE(MAX(sequence),0) FROM backup_outbox`).Scan(&maxSequence)

	if _, err := db.Exec(`CREATE TRIGGER fail_restore_asset BEFORE INSERT ON assets WHEN NEW.name='招商存款' BEGIN SELECT RAISE(ABORT,'forced restore failure'); END`); err != nil {
		t.Fatal(err)
	}
	failed := backupRequest(h, c, "", "POST", "/api/backup/restore", archive, "restore-rollback")
	if failed.Code != 400 {
		t.Fatalf("forced failure status %d: %s", failed.Code, failed.Body.String())
	}
	var name string
	if err := db.QueryRow(`SELECT name FROM assets WHERE id=1`).Scan(&name); err != nil || name != "招商存款" {
		t.Fatalf("rollback did not preserve original asset: %q %v", name, err)
	}
	if _, err := db.Exec(`DROP TRIGGER fail_restore_asset`); err != nil {
		t.Fatal(err)
	}
	restored := backupRequest(h, c, "", "POST", "/api/backup/restore", archive, "restore-outbox")
	if restored.Code != 200 {
		t.Fatalf("restore with capture status %d: %s", restored.Code, restored.Body.String())
	}
	var events int
	db.QueryRow(`SELECT COUNT(*) FROM backup_outbox WHERE sequence>?`, maxSequence).Scan(&events)
	if events == 0 {
		t.Fatal("restore did not emit backup capture events")
	}
	var rounds int
	db.QueryRow(`SELECT COUNT(*) FROM backup_outbox WHERE table_name='assets' AND row_data LIKE '%招商存款%'`).Scan(&rounds)
	if rounds == 0 {
		t.Fatal("asset capture event missing after restore")
	}
}

// TestBackupRequestValidation 验证方法、登录、dryRun 和大小限制的基础校验。
func TestBackupRequestValidation(t *testing.T) {
	_, h, c := apiFixture(t)
	for _, tc := range []struct {
		cookie *http.Cookie
		method string
		path   string
		body   []byte
		status int
	}{
		{nil, "GET", "/api/backup", nil, 401},
		{c, "POST", "/api/backup", nil, 405},
		{c, "GET", "/api/backup/restore", nil, 405},
		{c, "POST", "/api/backup/restore?dryRun=yes", nil, 400},
		{c, "POST", "/api/backup/restore?dryRun=true", nil, 400},
		{c, "POST", "/api/backup/restore?dryRun=false", nil, 400},
	} {
		w := backupRequest(h, tc.cookie, "", tc.method, tc.path, tc.body, "")
		if w.Code != tc.status {
			t.Fatalf("%s %s: got %d want %d", tc.method, tc.path, w.Code, tc.status)
		}
	}
	huge := bytes.Repeat([]byte{'x'}, maxBackupArchiveBytes+1)
	w := backupRequest(h, c, "", "POST", "/api/backup/restore?dryRun=true", huge, "")
	if w.Code != 413 {
		t.Fatalf("oversized upload: %d %s", w.Code, w.Body.String())
	}
}

// TestTermsBackupCompatibility 验证新版保留到期日，旧版按原始列序校验并补空值。
func TestTermsBackupCompatibility(t *testing.T) {
	db, h, c := apiFixture(t)
	seedBackupLedger(t, db)
	if _, err := db.Exec("UPDATE assets SET due_date='2028-02-29' WHERE id=1"); err != nil {
		t.Fatal(err)
	}
	w := exportRequest(h, c, "", "GET", "/api/backup")
	parsed, err := parseBackupArchive(w.Body.Bytes())
	if err != nil || parsed.tables["assets"][0]["due_date"] != "2028-02-29" {
		t.Fatal(err)
	}
	files, _ := backupZipFiles(t, w.Body.Bytes())
	var data backupData
	if err = json.Unmarshal(files[backupDataName], &data); err != nil {
		t.Fatal(err)
	}
	for _, row := range data.Tables["assets"] {
		delete(row, "due_date")
		delete(row, "debt_rate")
	}
	parsed.manifest.Version = 1
	legacy, err := parseBackupArchive(rehashBackup(t, parsed.manifest, data))
	if err != nil || legacy.tables["assets"][0]["due_date"] != "" || legacy.tables["assets"][0]["debt_rate"] != float64(0) {
		t.Fatal(err)
	}
}
