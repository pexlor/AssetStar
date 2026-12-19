package service

import (
	"fmt"
	"math"
	"sort"
	"time"
)

// PayRate 记录从指定自然月起生效的税前月薪，单位为分。
type PayRate struct {
	Month  string `json:"month"`
	Salary int64  `json:"salary"`
}

// BonusPart 表示一次年终奖发放，Share 使用百分之一百分点。
type BonusPart struct {
	Date  string `json:"date"`
	Share int    `json:"share"`
}

// YearBonus 以奖金所属年覆盖常规规则。固定金额单位为分，倍数使用该年末月薪。
type YearBonus struct {
	Year   int         `json:"year"`
	Mode   string      `json:"mode"`
	Amount int64       `json:"amount"`
	Months float64     `json:"months"`
	Parts  []BonusPart `json:"parts"`
}

// rateAt 按生效月份取最后一次调薪，没有调薪时沿用原工资。
func rateAt(base int64, rates []PayRate, month string) int64 {
	n := sort.Search(len(rates), func(i int) bool { return rates[i].Month > month })
	if n == 0 {
		return base
	}
	return rates[n-1].Salary
}

// setMonthlySalary 将旧版入口的改薪记为本月生效，初次设置和旧数据冲突确认除外。
func (i *Income) setMonthlySalary(amount int64, resolve bool) {
	if i.MonthlySalary == amount {
		return
	}
	if (i.MonthlySalary == 0 || resolve) && len(i.Rates) == 0 {
		i.BaseSalary = amount
	} else {
		month := accountToday()[:7]
		n := sort.Search(len(i.Rates), func(j int) bool { return i.Rates[j].Month >= month })
		if n == len(i.Rates) || i.Rates[n].Month != month {
			i.Rates = append(i.Rates, PayRate{})
			copy(i.Rates[n+1:], i.Rates[n:])
		}
		i.Rates[n] = PayRate{month, amount}
	}
	i.MonthlySalary = amount
}

// validatePayPlan 确保月份及年度唯一、每年分期日期有序且比例合计为百分之百。
func validatePayPlan(i Income) error {
	if len(i.Rates) > 1200 || len(i.Bonuses) > 150 || i.BaseSalary < 0 || i.BaseSalary > 1<<53-1 {
		return invalid("调薪或年终奖计划超出范围")
	}
	for n, r := range i.Rates {
		if !validDate(r.Month+"-01") || r.Month < "1900-01" || r.Salary < 0 || r.Salary > 1<<53-1 || (n > 0 && i.Rates[n-1].Month >= r.Month) {
			return invalid("调薪月份须按顺序排列且不能重复，金额须为非负数")
		}
	}
	seen := map[int]bool{}
	for _, b := range i.Bonuses {
		if b.Year < 1900 || b.Year > 2200 || seen[b.Year] {
			return invalid("年终奖所属年度无效或重复")
		}
		seen[b.Year] = true
		if b.Mode == "none" {
			if len(b.Parts) != 0 {
				return invalid("不发放的年度不能包含分期")
			}
			continue
		}
		if b.Mode != "fixed" && b.Mode != "months" || b.Mode == "fixed" && b.Amount <= 0 || b.Mode == "months" && (!finiteRange(b.Months, 0.01, 120) || b.gross(i) <= 0) || b.gross(i) > 1<<53-1 || len(b.Parts) == 0 || len(b.Parts) > 36 {
			return invalid("请检查奖金金额、月薪倍数和分期数")
		}
		sum := 0
		for n, p := range b.Parts {
			if !validDate(p.Date) || p.Share < 1 || p.Share > 10000 || p.Date < fmt.Sprintf("%04d-01-01", b.Year) || (n > 0 && p.Date <= b.Parts[n-1].Date) {
				return invalid("请按先后顺序设置发放日期，分期比例必须大于零")
			}
			sum += p.Share
		}
		if sum != 10000 {
			return invalid("分期比例合计必须为 100%")
		}
	}
	return nil
}

// gross 计算年度税前奖金，手工指定的年度金额不重复按入职天数折算。
func (b YearBonus) gross(i Income) int64 {
	if b.Mode == "months" {
		base := rateAt(i.BaseSalary, i.Rates, fmt.Sprintf("%04d-12", b.Year))
		return int64(math.Round(float64(base) * b.Months))
	}
	return b.Amount
}

// bonusEvents 对每期使用累计舍入，确保分期相加严格等于全年预计到手金额。
func bonusEvents(i Income, start, end string) ([]Cashflow, map[int]bool) {
	var events []Cashflow
	skip := map[int]bool{}
	for _, b := range i.Bonuses {
		skip[b.Year] = true
		if b.Mode == "none" {
			continue
		}
		gross := b.gross(i)
		total := int64(math.Round(float64(gross) * 0.9))
		var prior, priorGross, share int64
		for n, p := range b.Parts {
			share += int64(p.Share)
			cumulative := total/10000*share + (total%10000*share+5000)/10000
			amount := cumulative - prior
			prior = cumulative
			grossToDate := gross/10000*share + (gross%10000*share+5000)/10000
			grossPart := grossToDate - priorGross
			priorGross = grossToDate
			if p.Date <= start || p.Date > end {
				continue
			}
			events = append(events, Cashflow{Key: fmt.Sprintf("bonus:%d:%d", b.Year, n+1), Date: p.Date, Gross: grossPart, Amount: amount, Currency: "CNY", Kind: "bonus", Name: fmt.Sprintf("%d 年终奖 · 第 %d/%d 期", b.Year, n+1, len(b.Parts)), EarningYear: b.Year})
		}
	}
	return events, skip
}

// monthlyRate 返回工资单所属月份的月薪，适用于日薪、累计收入和发薪计算。
func (c *salaryCalculator) monthlyRate(day time.Time) float64 {
	if len(c.rates) == 0 {
		return float64(c.settings.MonthlySalary)
	}
	return float64(rateAt(c.base, c.rates, day.Format("2006-01")))
}
