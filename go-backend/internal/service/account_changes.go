package service

import (
	"database/sql"
	"encoding/json"
)

// ChangeItem 携带资产、归属、观测三个并发版本以及可选原币分值。
type ChangeItem struct {
	ID            int64  `json:"id"`
	Version       int64  `json:"version"`
	LinkID        *int64 `json:"link_id"`
	ObservationID *int64 `json:"observation_id"`
	Amount        *int64 `json:"amount"`
}

// ChangeRequest 手动整理或核对请求，账户零表示移回待分配。
type ChangeRequest struct {
	Kind           string       `json:"kind"`
	AccountID      *int64       `json:"account_id"`
	AccountVersion int64        `json:"account_version"`
	Items          []ChangeItem `json:"items"`
}

// AccountImpact 提供人民币变动预览，缺汇率时不返回可能误导的差额。
type AccountImpact struct {
	Complete bool            `json:"complete"`
	Delta    int64           `json:"delta"`
	Accounts map[int64]int64 `json:"accounts"`
}

// CompareAccounts 按同一事务前后的逐项人民币估值算出各账户净变动。
func CompareAccounts(before, after AccountBook) *AccountImpact {
	result := &AccountImpact{Complete: before.Complete && after.Complete, Accounts: map[int64]int64{}}
	if !result.Complete {
		return result
	}
	result.Delta = after.Total - before.Total
	for _, x := range before.Assets {
		result.Accounts[x.AccountID] -= *x.CNY
	}
	for _, x := range after.Assets {
		result.Accounts[x.AccountID] += *x.CNY
	}
	for id, d := range result.Accounts {
		if d == 0 {
			delete(result.Accounts, id)
		}
	}
	return result
}

// ChangeSet 同一事务的变更前后镜像按下标配对，作为预览、审计及反向操作依据。
type ChangeSet struct {
	Interest int64          `json:"interest,omitempty"` // 还款利息，单位为原币分。
	Receipt  *Receipt       `json:"receipt,omitempty"`
	Impact   *AccountImpact `json:"impact,omitempty"`
	ID       int64          `json:"id"`
	Kind     string         `json:"kind"`
	Before   []AccountAsset `json:"before"`
	After    []AccountAsset `json:"after"`
	Old      *Account       `json:"old,omitempty"`
	Account  *Account       `json:"account,omitempty"`
	UndoOf   int64          `json:"undo_of"`
	Date     string         `json:"date"`
}

// saveChange 记录一次变更，批次明细序列化在同一行，避免拆散操作。
func saveChange(tx *sql.Tx, uid int64, c ChangeSet) (ChangeSet, error) {
	raw, err := json.Marshal(c)
	if err != nil {
		return c, err
	}
	res, err := tx.Exec("INSERT INTO change_sets(user_id,kind,payload,undo_of) VALUES(?,?,?,?)", uid, c.Kind, string(raw), c.UndoOf)
	if err != nil {
		return c, err
	}
	c.ID, err = res.LastInsertId()
	return c, err
}

// ChangeHistory 按倒序游标读取本人最近变更。
func ChangeHistory(tx *sql.Tx, uid, before int64) ([]ChangeSet, error) {
	rows, err := tx.Query("SELECT id,payload,created_at FROM change_sets WHERE user_id=? AND (?=0 OR id<?) ORDER BY id DESC LIMIT 30", uid, before, before)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []ChangeSet{}
	for rows.Next() {
		var id int64
		var raw, date string
		var c ChangeSet
		if err = rows.Scan(&id, &raw, &date); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(raw), &c); err != nil {
			return nil, err
		}
		c.ID = id
		c.Date = date
		list = append(list, c)
	}
	return list, rows.Err()
}

// AccountInput 将未填写字段与主动清空机构区分开。
type AccountInput struct {
	Name        *string `json:"name"`
	Kind        *string `json:"kind"`
	Institution *string `json:"institution"`
	Version     int64   `json:"version"`
	Archive     bool    `json:"archive"`
}

// SaveAccount 维护账户与其历史，编辑时仅修改明确提交的字段。
func SaveAccount(tx *sql.Tx, uid, id int64, input AccountInput) (ChangeSet, error) {
	x := Account{ID: id, Version: input.Version, Archive: input.Archive}
	c := ChangeSet{Kind: "create"}
	if x.ID > 0 {
		old, err := getAccount(tx, uid, x.ID)
		if err != nil {
			return c, err
		}
		if old.Archive || old.Version != x.Version {
			return c, accountConflict("账户已变化，请刷新")
		}
		c.Old = &old
		x.Name, x.Kind, x.Institution = old.Name, old.Kind, old.Institution
		c.Kind = "edit"
		if x.Archive {
			c.Kind = "archive"
			x = old
			x.Archive = true
		}
	} else if x.Archive || x.ID < 0 {
		return c, invalid("账户参数无效")
	}
	if !x.Archive {
		if input.Name == nil && input.Kind == nil && input.Institution == nil {
			return c, invalid("请提供账户资料")
		}
		if input.Name != nil {
			x.Name = *input.Name
		}
		if input.Kind != nil {
			x.Kind = *input.Kind
		}
		if input.Institution != nil {
			x.Institution = *input.Institution
		}
	}
	a, err := putAccount(tx, uid, x)
	if err != nil {
		return c, err
	}
	c.Account = &a
	return saveChange(tx, uid, c)
}

// bindAsset 结束原归属，保留旧关系便于追查调整经过。
func bindAsset(tx *sql.Tx, uid, id, target int64) error {
	if target != 0 {
		a, err := getAccount(tx, uid, target)
		if err != nil {
			return err
		}
		if a.Archive {
			return accountConflict("目标账户已归档")
		}
	}
	if _, err := tx.Exec("UPDATE asset_account_links SET ended_at=CURRENT_TIMESTAMP WHERE user_id=? AND asset_id=? AND ended_at=''", uid, id); err != nil {
		return err
	}
	_, err := tx.Exec("INSERT INTO asset_account_links(user_id,asset_id,account_id) VALUES(?,?,?)", uid, id, target)
	return err
}

// recordObservation 将人工确认与行情更新分开，暂存时金额只写入观测表。
func recordObservation(tx *sql.Tx, a Asset, source string, amount int64) error {
	_, err := tx.Exec("INSERT INTO asset_observations(user_id,asset_id,source,amount,currency,quantity) VALUES(?,?,?,?,?,?)", a.UserID, a.ID, source, amount, a.Currency, a.Quantity)
	return err
}

// assetState 加载同一事务内的资产和当前归属。
func assetState(tx *sql.Tx, uid, id int64, archived bool) (AccountAsset, error) {
	a, err := GetAsset(tx, uid, id, archived)
	if err != nil {
		return AccountAsset{}, err
	}
	return readDetail(tx, a)
}

// RecordAssetEdit 将原资产表单写入也纳入变更记录；行情定时任务不调用此入口。
func RecordAssetEdit(tx *sql.Tx, kind string, before, after Asset, target int64) error {
	c := ChangeSet{Kind: kind}
	uid := after.UserID
	if before.ID != 0 {
		prev, err := readDetail(tx, before)
		if err != nil {
			return err
		}
		c.Before = []AccountAsset{prev}
	}
	if target != 0 {
		if err := bindAsset(tx, uid, after.ID, target); err != nil {
			return err
		}
	}
	if kind != "asset_archive" && (before.ID == 0 || before.Amount != after.Amount || before.Currency != after.Currency || !sameQuantity(before.Quantity, after.Quantity)) {
		if err := recordObservation(tx, after, "manual", after.Amount); err != nil {
			return err
		}
	}
	next, err := readDetail(tx, after)
	if err != nil {
		return err
	}
	c.After = []AccountAsset{next}
	_, err = saveChange(tx, uid, c)
	return err
}

// sameQuantity 对比可为空的持仓数量。
func sameQuantity(a, b *float64) bool {
	return a == nil && b == nil || a != nil && b != nil && *a == *b
}

// applyObservation 验证观测版本，份额变化需经原有持仓编辑估值路径。
func applyObservation(tx *sql.Tx, x AccountAsset, it ChangeItem, kind string) error {
	if it.ObservationID == nil || *it.ObservationID != x.Observation.ID {
		return accountConflict("核对信息已更新，请刷新")
	}
	if kind == "confirm" {
		if it.Amount != nil {
			return invalid("确认原值不能修改金额")
		}
		return recordObservation(tx, x.Asset, kind, x.Amount)
	}
	if kind != "balance" && kind != "pending" {
		return invalid("未知操作")
	}
	if x.Quantity != nil || x.Category == "fixed" || it.Amount == nil || *it.Amount < 0 || *it.Amount > 9007199254740991 {
		return invalid("请选择可核对的余额并填写有效金额")
	}
	if kind == "balance" && *it.Amount != x.Amount {
		if _, err := tx.Exec("UPDATE assets SET amount=? WHERE user_id=? AND id=?", *it.Amount, x.UserID, x.ID); err != nil {
			return err
		}
	}
	return recordObservation(tx, x.Asset, kind, *it.Amount)
}

// ApplyChanges 批量校验归属和资产版本，任何一项失败均由外层事务回滚。
func ApplyChanges(tx *sql.Tx, uid int64, r ChangeRequest) (ChangeSet, error) {
	c := ChangeSet{Kind: r.Kind}
	if len(r.Items) == 0 || len(r.Items) > 500 {
		return c, invalid("请选择 1 至 500 项资产")
	}
	if r.Kind == "assign" {
		if r.AccountID == nil {
			return c, invalid("请选择目标账户")
		}
		if *r.AccountID != 0 {
			a, err := getAccount(tx, uid, *r.AccountID)
			if err != nil {
				return c, err
			}
			if a.Archive || a.Version != r.AccountVersion {
				return c, accountConflict("目标账户已变化，请刷新")
			}
		}
	} else if r.AccountID != nil {
		return c, invalid("核对时不能改变归属")
	}
	seen := map[int64]bool{}
	for _, it := range r.Items {
		if seen[it.ID] {
			return c, invalid("重复的资产")
		}
		seen[it.ID] = true
		x, err := assetState(tx, uid, it.ID, false)
		if err != nil {
			return c, err
		}
		if x.Version != it.Version || it.LinkID == nil || *it.LinkID != x.LinkID {
			return c, accountConflict("资产或归属已变化，请刷新")
		}
		c.Before = append(c.Before, x)
		if r.Kind == "assign" {
			if x.AccountID == *r.AccountID || it.Amount != nil {
				return c, invalid("请仅选择需要调整归属的资产")
			}
			err = bindAsset(tx, uid, x.ID, *r.AccountID)
		} else {
			err = applyObservation(tx, x, it, r.Kind)
		}
		if err != nil {
			return c, err
		}
		next, err := assetState(tx, uid, it.ID, false)
		if err != nil {
			return c, err
		}
		c.After = append(c.After, next)
	}
	return finishChange(tx, uid, c)
}

// finishChange 仅影响归属时更新账户快照，不覆盖已有总资产历史。
func finishChange(tx *sql.Tx, uid int64, c ChangeSet) (ChangeSet, error) {
	if c.Kind == "receipt" && len(c.After) == 0 {
		return saveChange(tx, uid, c)
	}
	switch c.Kind {
	case "assign":
		b, err := ReadAccounts(tx, uid)
		if err != nil {
			return c, err
		}
		if err = snapshotAccounts(tx, uid, b, accountToday()); err != nil {
			return c, err
		}
	case "repayment", "receipt", "balance", "asset_create", "asset_edit", "asset_archive":
		if _, err := SnapshotTx(tx, uid, "asset_change"); err != nil {
			return c, err
		}
	}
	return saveChange(tx, uid, c)
}

// UndoLatest 只允许撤销最近的未反向操作；对行情改写的持仓拒绝覆盖。
func UndoLatest(tx *sql.Tx, uid, id int64) (ChangeSet, error) {
	var c ChangeSet
	history, err := ChangeHistory(tx, uid, 0)
	if err != nil {
		return c, err
	}
	if len(history) == 0 || history[0].ID != id || history[0].UndoOf != 0 {
		return c, accountConflict("仅可撤销最近一次未撤销的变更")
	}
	prev := history[0]
	c.Kind = prev.Kind
	c.Receipt = prev.Receipt
	c.Interest = prev.Interest
	c.UndoOf = id
	if prev.Account != nil {
		current, e := getAccount(tx, uid, prev.Account.ID)
		if e != nil {
			return c, e
		}
		if current.Version != prev.Account.Version {
			return c, accountConflict("账户已有后续修改")
		}
		desired := current
		desired.Archive = true
		if prev.Old != nil {
			desired = *prev.Old
			desired.Version = current.Version
		}
		next, e := putAccount(tx, uid, desired)
		if e != nil {
			return c, e
		}
		c.Old = &current
		c.Account = &next
	}
	for i, expected := range prev.After {
		x, e := assetState(tx, uid, expected.ID, true)
		if e != nil {
			return c, e
		}
		if x.LinkID != expected.LinkID || x.Observation.ID != expected.Observation.ID || x.ArchivedAt != nil && prev.Kind != "asset_archive" && prev.Kind != "repayment" || x.Version != expected.Version && prev.Kind != "assign" && prev.Kind != "confirm" {
			return c, accountConflict("资产已有后续修改，无法直接撤销")
		}
		c.Before = append(c.Before, x)
		if prev.Kind == "asset_create" {
			_, e = ArchiveAsset(tx, uid, x.ID)
		} else {
			old := prev.Before[i]
			switch prev.Kind {
			case "assign":
				e = bindAsset(tx, uid, x.ID, old.AccountID)
			case "repayment", "receipt", "balance", "asset_edit", "asset_archive":
				_, e = tx.Exec("UPDATE assets SET name=?,note=?,amount=?,quantity=?,currency=?,annual_rate=?,due_date=?,debt_rate=?,archived_at=NULL WHERE user_id=? AND id=?", old.Name, old.Note, old.Amount, old.Quantity, old.Currency, old.AnnualRate, old.DueDate, old.DebtRate, uid, x.ID)
			}
			if e == nil && old.Observation.ID != x.Observation.ID {
				_, e = tx.Exec("DELETE FROM asset_observations WHERE user_id=? AND asset_id=? AND id=?", uid, x.ID, x.Observation.ID)
			}
		}
		if e != nil {
			return c, e
		}
		next, e := assetState(tx, uid, x.ID, true)
		if e != nil {
			return c, e
		}
		c.After = append(c.After, next)
	}
	return finishChange(tx, uid, c)
}
