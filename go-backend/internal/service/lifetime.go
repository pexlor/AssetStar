package service

import (
	"database/sql"
	"math"
	"time"
)

// LifetimeItem 以工资所属月或额外收入日期归集，缺少汇率时保留原币金额。
type LifetimeItem struct {
	Key      string `json:"key"`
	Kind     string `json:"kind"`
	Name     string `json:"name"`
	Date     string `json:"date"`
	Currency string `json:"currency"`
	Amount   int64  `json:"amount"`
	CNY      *int64 `json:"cny"`
	Status   string `json:"status"`
	Gross    bool   `json:"gross,omitempty"`
}

// incomeCNY 仅使用指定日的历史汇率，缺少记录时不以实时汇率替代。
func incomeCNY(q Queryer, currency, date string, amount int64) (*int64, error) {
	if currency == "CNY" {
		return &amount, nil
	}
	var rate float64
	err := q.QueryRow("SELECT cny_rate FROM exchange_rate_history WHERE currency=? AND rate_date=?", currency, date).Scan(&rate)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	value := math.Round(float64(amount) * rate)
	if !(rate > 0 && value <= 1<<53-1) {
		return nil, nil
	}
	cents := int64(value)
	return &cents, nil
}

// lifetime 只累计入职后的收入。先取有效到账记录，再按同一标识补齐尚未确认的工资与到期现金流。
func (c *salaryCalculator) lifetime(q Queryer, i Income, now time.Time, receipts map[string]Receipt) ([]LifetimeItem, error) {
	items := []LifetimeItem{}
	if c.startDate == nil || c.startDate.After(now) {
		return items, nil
	}
	start, today := salaryDateKey(*c.startDate), salaryDateKey(now)
	for _, r := range receipts {
		s := r.Slip
		if r.Unpaid || r.Received > today || r.Received < start || s.Kind == "salary" && s.Month < start[:7] {
			continue
		}
		items = append(items, LifetimeItem{Key: s.Key, Name: s.Name, Kind: s.Kind, Date: r.Received, Amount: r.Actual, Currency: s.Currency, CNY: r.CNY, Status: "paid"})
	}
	for m := salaryMonthStart(*c.startDate); !m.After(now); m = m.AddDate(0, 1, 0) {
		month := m.Format("2006-01")
		key := "salary:" + month
		if _, ok := receipts[key]; ok || c.monthlyRate(m) <= 0 {
			continue
		}
		var amount int64
		status := "pending"
		if month == today[:7] {
			status = "current"
			gross := c.sumEarnings(maxTime(m, *c.startDate), salaryDateOnly(now), now)
			if c.settings.Payroll.IsEnabled {
				gross = c.netAmountForGross(gross, now)
			}
			amount = salaryRoundFloatCents(gross)
		} else {
			payout := c.projectedPayout(m)
			amount = salaryRoundFloatCents(payout.total)
			if c.settings.Payroll.IsEnabled {
				amount = c.netBreakdown(payout).NetPay
			}
		}
		items = append(items, LifetimeItem{Key: key, Kind: "salary", Name: month + " 工资", Date: month, Amount: amount, Currency: "CNY", CNY: &amount, Status: status, Gross: !c.settings.Payroll.IsEnabled})
	}
	for _, s := range CompensationEvents(i, c.startDate.AddDate(0, 0, -1), now) {
		if _, ok := receipts[s.Key]; ok {
			continue
		}
		items = append(items, LifetimeItem{Key: s.Key, Name: s.Name, Kind: s.Kind, Date: s.Date, Amount: s.Amount, Currency: s.Currency, Status: "pending"})
	}
	for n, x := range items {
		if x.CNY != nil {
			continue
		}
		converted, err := incomeCNY(q, x.Currency, x.Date, x.Amount)
		if err != nil {
			return nil, err
		}
		items[n].CNY = converted
	}
	return items, nil
}
