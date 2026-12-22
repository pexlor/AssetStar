package service

import (
	"database/sql"
	"math"
	"strings"
	"time"
)

// Account 是不保存冗余余额的资产容器，归档后保留历史身份。
type Account struct {
	ID          int64  `json:"id"`
	Name        string `json:"name"`
	Kind        string `json:"kind"`
	Institution string `json:"institution"`
	Version     int64  `json:"version"`
	Archive     bool   `json:"archive"`
}

// Observation 记录实际确认值，暂存项只用于比对。
type Observation struct {
	ID       int64    `json:"id"`
	Source   string   `json:"source"`
	Amount   int64    `json:"amount"`
	Currency string   `json:"currency"`
	Quantity *float64 `json:"quantity"`
	Date     string   `json:"date"`
}

// AccountAsset 组合原账本、当前归属、人工确认与估值日期。
type AccountAsset struct {
	Asset
	AccountID   int64       `json:"account_id"`
	LinkID      int64       `json:"link_id"`
	Observation Observation `json:"observation"`
	Confirmed   string      `json:"confirmed"`
	PriceDate   string      `json:"price_date"`
	RateDate    string      `json:"rate_date"`
	CNY         *int64      `json:"cny"`
}

// AccountBook 汇总当前用户的账面资产，总资产、总负债与净资产均以人民币分表示。
type AccountBook struct {
	Accounts       []Account      `json:"accounts"`
	Assets         []AccountAsset `json:"assets"`
	AssetsCNY      int64          `json:"assets_cny"`      // 非负债资产折合人民币合计。
	LiabilitiesCNY int64          `json:"liabilities_cny"` // 负债折合人民币合计，以正数保存金额大小。
	Total          int64          `json:"total_cny"`       // 净资产，等于资产合计减负债合计。
	Complete       bool           `json:"complete"`
	RateDate       string         `json:"rate_date"`
}

// accountConflict 表示需要重新读取最新账本后再确认的冲突。
func accountConflict(msg string) error { return &APIError{409, "account_conflict", msg} }

// getAccount 校验账户所属用户及归档状态。
func getAccount(tx *sql.Tx, uid, id int64) (Account, error) {
	var a Account
	err := tx.QueryRow("SELECT id,name,kind,institution,version,archived_at IS NOT NULL FROM accounts WHERE user_id=? AND id=?", uid, id).Scan(&a.ID, &a.Name, &a.Kind, &a.Institution, &a.Version, &a.Archive)
	if err == sql.ErrNoRows {
		return a, &APIError{404, "not_found", "账户不存在"}
	}
	return a, err
}

// readDetail 批量读和单项预览共用同一组字段，避免对每项资产单独查询确认记录。
func readDetail(tx *sql.Tx, a Asset) (AccountAsset, error) {
	details, err := readAccountDetails(tx, a.UserID, a.ID)
	if err != nil {
		return AccountAsset{}, err
	}
	x := details[a.ID]
	x.Asset = a
	return x, nil
}

// readAccountDetails 利用归属唯一索引和最新观测索引在一条查询中返回明细，包含指定的归档项。
func readAccountDetails(tx *sql.Tx, uid, id int64) (map[int64]AccountAsset, error) {
	rows, err := tx.Query(`SELECT a.id,COALESCE(l.id,0),COALESCE(l.account_id,0),
 COALESCE(o.id,0),COALESCE(o.source,''),COALESCE(o.amount,0),COALESCE(o.currency,''),o.quantity,COALESCE(o.created_at,''),
 COALESCE((SELECT created_at FROM asset_observations WHERE user_id=a.user_id AND asset_id=a.id AND source<>'pending' ORDER BY id DESC LIMIT 1),''),
 COALESCE((SELECT price_date FROM asset_daily_snapshots WHERE user_id=a.user_id AND asset_id=a.id ORDER BY snapshot_date DESC LIMIT 1),'')
 FROM assets a LEFT JOIN asset_account_links l ON l.user_id=a.user_id AND l.asset_id=a.id AND l.ended_at=''
 LEFT JOIN asset_observations o ON o.id=(SELECT id FROM asset_observations WHERE user_id=a.user_id AND asset_id=a.id ORDER BY id DESC LIMIT 1)
 WHERE a.user_id=? AND ((?=0 AND a.archived_at IS NULL) OR a.id=?)`, uid, id, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	details := map[int64]AccountAsset{}
	for rows.Next() {
		var x AccountAsset
		o := &x.Observation
		if err = rows.Scan(&x.ID, &x.LinkID, &x.AccountID, &o.ID, &o.Source, &o.Amount, &o.Currency, &o.Quantity, &o.Date, &x.Confirmed, &x.PriceDate); err != nil {
			return nil, err
		}
		details[x.ID] = x
	}
	return details, rows.Err()
}

// ReadAccounts 在同一事务中按单项折算后相加，负债以负值写入明细，供总历史和账户视图共用。
func ReadAccounts(tx *sql.Tx, uid int64) (AccountBook, error) {
	b := AccountBook{Complete: true, Accounts: []Account{}, Assets: []AccountAsset{}}
	rows, err := tx.Query("SELECT id,name,kind,institution,version,archived_at IS NOT NULL FROM accounts WHERE user_id=? ORDER BY id", uid)
	if err != nil {
		return b, err
	}
	defer rows.Close()
	for rows.Next() {
		var a Account
		if err = rows.Scan(&a.ID, &a.Name, &a.Kind, &a.Institution, &a.Version, &a.Archive); err != nil {
			return b, err
		}
		b.Accounts = append(b.Accounts, a)
	}
	if err = rows.Err(); err != nil {
		return b, err
	}
	rates := map[string]float64{"CNY": 1}
	dates := map[string]string{}
	rows, err = tx.Query("SELECT currency,cny_rate,rate_date FROM exchange_rates")
	if err != nil {
		return b, err
	}
	defer rows.Close()
	for rows.Next() {
		var c, d string
		var rate float64
		if err = rows.Scan(&c, &rate, &d); err != nil {
			return b, err
		}
		rates[c] = rate
		dates[c] = d
		if d > b.RateDate {
			b.RateDate = d
		}
	}
	if err = rows.Err(); err != nil {
		return b, err
	}
	assets, err := ListAssets(tx, uid, false)
	if err != nil {
		return b, err
	}
	details, err := readAccountDetails(tx, uid, 0)
	if err != nil {
		return b, err
	}
	for _, a := range assets {
		x := details[a.ID]
		x.Asset = a
		x.RateDate = dates[a.Currency]
		rate := rates[a.Currency]
		if !positiveFinite(rate) {
			b.Complete = false
		} else {
			n := math.Round(float64(a.Amount) * rate)
			if n < 0 || n >= float64(math.MaxInt64) {
				return b, invalid("资产汇总超出可表示范围")
			}
			converted := int64(n)
			if IsLiability(a.Category) {
				if b.LiabilitiesCNY > math.MaxInt64-converted {
					return b, invalid("负债汇总超出可表示范围")
				}
				b.LiabilitiesCNY += converted
				converted = -converted
			} else {
				if b.AssetsCNY > math.MaxInt64-converted {
					return b, invalid("资产汇总超出可表示范围")
				}
				b.AssetsCNY += converted
			}
			x.CNY = &converted
		}
		b.Assets = append(b.Assets, x)
	}
	b.Total = b.AssetsCNY - b.LiabilitiesCNY
	return b, nil
}

// snapshotAccounts 每个上海自然日只保留各账户分币种的最后状态，未分配使用编号零。
func snapshotAccounts(tx *sql.Tx, uid int64, b AccountBook, date string) error {
	if !b.Complete {
		return nil
	}
	if _, err := tx.Exec("DELETE FROM account_daily_balances WHERE user_id=? AND snapshot_date=?", uid, date); err != nil {
		return err
	}
	// balanceKey 按账户及币种汇总，避免同一天每条资产都触发备份。
	type balanceKey struct {
		account  int64
		currency string
	}
	// dailyTotal 同时保留带符号原币净额和逐项舍入后的人民币净额。
	type dailyTotal struct {
		amount, cny int64
		rateDate    string
	}
	totals := map[balanceKey]dailyTotal{}
	occupied := map[int64]bool{}
	for _, x := range b.Assets {
		k := balanceKey{x.AccountID, x.Currency}
		v := totals[k]
		amount := x.Amount
		if IsLiability(x.Category) {
			amount = -amount
		}
		var ok bool
		if v.amount, ok = checkedAdd(v.amount, amount); !ok {
			return invalid("账户原币净额超出可表示范围")
		}
		if v.cny, ok = checkedAdd(v.cny, *x.CNY); !ok {
			return invalid("账户人民币净额超出可表示范围")
		}
		v.rateDate = x.RateDate
		totals[k] = v
		occupied[x.AccountID] = true
	}
	for _, a := range b.Accounts {
		if !a.Archive && !occupied[a.ID] {
			totals[balanceKey{a.ID, "CNY"}] = dailyTotal{}
		}
	}
	for k, v := range totals {
		if _, err := tx.Exec("INSERT INTO account_daily_balances(user_id,snapshot_date,account_id,currency,amount,total_cny,rate_date) VALUES(?,?,?,?,?,?,?)", uid, date, k.account, k.currency, v.amount, v.cny, v.rateDate); err != nil {
			return err
		}
	}
	return nil
}

// accountToday 与总资产日快照使用同一时区。
func accountToday() string { return time.Now().In(planningZone).Format("2006-01-02") }

// putAccount 在当前用户下创建、编辑或归档空账户，拒绝重名。
func putAccount(tx *sql.Tx, uid int64, x Account) (Account, error) {
	x.Name = strings.TrimSpace(x.Name)
	x.Institution = strings.TrimSpace(x.Institution)
	if x.Name == "" || x.Name == "待分配" || len([]rune(x.Name)) > 60 || len([]rune(x.Institution)) > 100 {
		return x, invalid("请填写有效的账户名称和机构")
	}
	switch x.Kind {
	case "bank", "broker", "wallet", "other":
	default:
		return x, invalid("账户类型无效")
	}
	var count int
	if x.Archive {
		if err := tx.QueryRow(`SELECT count(*) FROM asset_account_links l JOIN assets a ON a.id=l.asset_id AND a.user_id=l.user_id WHERE l.user_id=? AND l.account_id=? AND l.ended_at='' AND a.archived_at IS NULL`, uid, x.ID).Scan(&count); err != nil {
			return x, err
		}
		if count > 0 {
			return x, accountConflict("请先移出账户内的资产")
		}
	} else {
		if err := tx.QueryRow("SELECT count(*) FROM accounts WHERE user_id=? AND id<>? AND name=? COLLATE NOCASE AND archived_at IS NULL", uid, x.ID, x.Name).Scan(&count); err != nil {
			return x, err
		}
		if count > 0 {
			return x, accountConflict("已有同名账户")
		}
	}
	if x.ID == 0 {
		res, err := tx.Exec("INSERT INTO accounts(user_id,name,kind,institution) VALUES(?,?,?,?)", uid, x.Name, x.Kind, x.Institution)
		if err != nil {
			return x, err
		}
		x.ID, err = res.LastInsertId()
		if err != nil {
			return x, err
		}
	} else {
		res, err := tx.Exec(`UPDATE accounts SET name=?,kind=?,institution=?,archived_at=CASE WHEN ? THEN CURRENT_TIMESTAMP ELSE NULL END,version=version+1 WHERE user_id=? AND id=? AND version=?`, x.Name, x.Kind, x.Institution, x.Archive, uid, x.ID, x.Version)
		if err != nil {
			return x, err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return x, accountConflict("账户已变化，请刷新")
		}
	}
	return getAccount(tx, uid, x.ID)
}
