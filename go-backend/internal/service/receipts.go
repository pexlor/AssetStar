package service

import (
	"database/sql"
	"encoding/json"
	"sort"
	"strings"
	"time"
)

// PaySlip 描述工资所属月或奖金、期权的发放月。确认时固化计算结果。
type PaySlip struct {
	Cashflow
	Month   string                  `json:"month"`
	Payout  *SalaryPayout           `json:"payout,omitempty"`
	Payroll *SalaryPayrollBreakdown `json:"payroll,omitempty"`
}

// Receipt 将实际到账与确认时的工资单、资产及账户名称一并保存。
type Receipt struct {
	Revision  int64   `json:"revision,omitempty"`
	Unpaid    bool    `json:"unpaid,omitempty"`
	CNY       *int64  `json:"cny,omitempty"`
	Slip      PaySlip `json:"slip"`
	Actual    int64   `json:"actual"`
	Received  string  `json:"received"`
	AssetID   int64   `json:"asset_id,omitempty"`
	AccountID int64   `json:"account_id,omitempty"`
	Target    string  `json:"target,omitempty"`
	Credit    bool    `json:"credit"`
}

// ReceiptInput 通过工资单标识匹配服务端计算结果，金额使用原币分。
type ReceiptInput struct {
	Revision int64       `json:"revision,omitempty"`
	Unpaid   bool        `json:"unpaid,omitempty"`
	Version  *int64      `json:"version"`
	Month    string      `json:"month"`
	Key      string      `json:"key"`
	Expected int64       `json:"expected"`
	Actual   int64       `json:"actual"`
	Received string      `json:"received"`
	Asset    *ChangeItem `json:"asset,omitempty"`
	Credit   bool        `json:"credit"`
}

// ReadReceipts 从已有可备份的变更日志读取有效到账，撤销项不再占用工资单。
func ReadReceipts(q Queryer, uid int64) (map[string]Receipt, error) {
	rows, err := q.Query(`SELECT c.id,c.payload FROM change_sets c WHERE c.user_id=? AND c.kind='receipt' AND c.undo_of=0 AND NOT EXISTS(SELECT 1 FROM change_sets u WHERE u.user_id=c.user_id AND u.undo_of>0 AND u.undo_of=c.id) ORDER BY c.id`, uid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := map[string]Receipt{}
	for rows.Next() {
		var raw string
		var c ChangeSet
		var revision int64
		if err = rows.Scan(&revision, &raw); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(raw), &c); err != nil {
			return nil, err
		}
		if c.Receipt != nil {
			c.Receipt.Revision = revision
			result[c.Receipt.Slip.Key] = *c.Receipt
		}
	}
	return result, rows.Err()
}

// annualSlips 按工资所属月份和额外收入计划发放月整理年度清单，已确认记录优先。
func (c *salaryCalculator) annualSlips(i Income, year int, now time.Time, receipts map[string]Receipt) []PaySlip {
	first := time.Date(year, 1, 1, 0, 0, 0, 0, planningZone)
	items := []PaySlip{}
	for n := 0; n < 12; n++ {
		m := first.AddDate(0, n, 0)
		if m.After(now) || c.monthlyRate(m) <= 0 || c.startDate != nil && m.Before(salaryMonthStart(*c.startDate)) {
			continue
		}
		month := m.Format("2006-01")
		payout := c.projectedPayout(m)
		payday, _ := c.nextPayday(m.AddDate(0, 1, 0))
		slip := PaySlip{Month: month, Payout: salaryPayoutFromFloat(payout), Cashflow: Cashflow{Key: "salary:" + month, Kind: "salary", Currency: "CNY", Date: salaryDateKey(payday), Name: month + " 工资", Amount: salaryRoundFloatCents(payout.total)}}
		if c.settings.Payroll.IsEnabled {
			net := c.netBreakdown(payout)
			slip.Payroll = &net
			slip.Amount = net.NetPay
		}
		if _, ok := receipts[slip.Key]; !ok {
			items = append(items, slip)
		}
	}
	for _, e := range CompensationEvents(i, first.AddDate(0, 0, -1), first.AddDate(1, 0, -1)) {
		if _, ok := receipts[e.Key]; !ok {
			items = append(items, PaySlip{Month: e.Date[:7], Cashflow: e})
		}
	}
	for _, r := range receipts {
		if r.Slip.Month[:4] == first.Format("2006") {
			items = append(items, r.Slip)
		}
	}
	sort.Slice(items, func(a, b int) bool {
		if items[a].Month == items[b].Month {
			return items[a].Key < items[b].Key
		}
		return items[a].Month > items[b].Month
	})
	return items
}

// ConfirmReceipt 在同一写事务核对收入和余额版本、记录实际金额，按需更新存款及当日快照。
func ConfirmReceipt(tx *sql.Tx, uid int64, x ReceiptInput) (ChangeSet, error) {
	change := ChangeSet{Kind: "receipt"}
	if x.Unpaid && (x.Actual != 0 || x.Credit || x.Asset != nil || x.Received != "") {
		return change, invalid("未发放不能同时入账")
	}
	if !validDate(x.Month+"-01") || !x.Unpaid && (!validDate(x.Received) || x.Received > accountToday() || x.Actual <= 0 || x.Actual > 1<<53-1 || x.Received[:7] < x.Month && strings.HasPrefix(x.Key, "salary:")) {
		return change, invalid("请检查所属月份、实际到账日期及金额")
	}
	cal, err := ReadSalaryCalendar(tx, uid, x.Month, time.Now())
	if err != nil {
		return change, err
	}
	prior, exists := cal.Receipts[x.Key]
	if prior.Revision != x.Revision {
		return change, accountConflict("该笔收入已变化，请刷新")
	}
	if cal.Settings.IncomeSalary != nil || cal.Settings.BonusStart != "" || x.Version == nil || cal.Income.Version != *x.Version {
		return change, accountConflict("收入设置已变化，请刷新核对")
	}
	var slip PaySlip
	for _, s := range cal.Slips {
		if s.Key == x.Key && s.Month == x.Month {
			slip = s
			break
		}
	}
	if slip.Key == "" || slip.Amount != x.Expected {
		return change, accountConflict("工资单已变化，请刷新后重试")
	}
	r := &Receipt{Slip: slip, Actual: x.Actual, Received: x.Received, Credit: x.Credit}
	change.Receipt = r
	r.Unpaid = x.Unpaid
	if exists && !prior.Unpaid {
		// 更正只允许沿用原有入账方式，避免把历史入账移动到其他存款。
		if x.Unpaid || x.Credit != prior.Credit || x.Asset != nil && x.Asset.ID != prior.AssetID || !x.Credit && x.Asset != nil {
			return change, invalid("更正须保留原收款方式")
		}
		r.AssetID, r.AccountID, r.Target = prior.AssetID, prior.AccountID, prior.Target
	}
	if !x.Unpaid {
		if prior.CNY != nil && prior.Received == x.Received && prior.Actual == x.Actual {
			r.CNY = prior.CNY
		} else {
			r.CNY, err = incomeCNY(tx, slip.Currency, x.Received, x.Actual)
			if err != nil {
				return change, err
			}
		}
	}
	if x.Asset == nil {
		if x.Credit {
			return change, invalid("请选择收款资产")
		}
		return saveChange(tx, uid, change)
	}
	it := *x.Asset
	a, err := assetState(tx, uid, it.ID, false)
	if err != nil {
		return change, err
	}
	if a.Version != it.Version || it.LinkID == nil || *it.LinkID != a.LinkID || it.ObservationID == nil || *it.ObservationID != a.Observation.ID {
		return change, accountConflict("收款资产已变化，请重新选择")
	}
	if a.Currency != slip.Currency || a.Quantity != nil || a.Category != "deposit" {
		return change, invalid("请选择同币种的存款")
	}
	r.AssetID = a.ID
	r.AccountID = a.AccountID
	r.Target = a.Name
	if a.AccountID != 0 {
		acc, err := getAccount(tx, uid, a.AccountID)
		if err != nil {
			return change, err
		}
		if acc.Archive {
			return change, invalid("账户已归档")
		}
		r.Target = acc.Name + " · " + a.Name
	}
	if !x.Credit {
		return saveChange(tx, uid, change)
	}
	if a.Observation.Source == "pending" {
		return change, accountConflict("请先核对该资产的待处理差异")
	}
	if prior.Credit && a.AccountID != prior.AccountID {
		return change, accountConflict("存款归属已变化，请先核对收款账户")
	}
	delta := x.Actual - prior.Actual
	if delta == 0 {
		return saveChange(tx, uid, change)
	}
	total := a.Amount + delta
	if total < 0 {
		return change, invalid("更正后余额不足，请核对存款")
	}
	it.Amount = &total
	if err = applyObservation(tx, a, it, "balance"); err != nil {
		return change, err
	}
	updated, err := assetState(tx, uid, a.ID, false)
	if err != nil {
		return change, err
	}
	change.Before = []AccountAsset{a}
	change.After = []AccountAsset{updated}
	return finishChange(tx, uid, change)
}
