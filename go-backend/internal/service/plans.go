// 计划持久化逻辑：读取和更新收入设置、退休目标及目标明细。

package service

import (
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"time"
)

// ReadIncome 读取收入与薪酬计划，并生成以上海当前日期为起点的未来现金流。
func ReadIncome(q Queryer, userID int64) (Income, error) {
	var i Income
	var raw string
	err := q.QueryRow(`SELECT monthly_salary,monthly_savings,annual_bonus,updated_at,version,compensation FROM income_settings WHERE user_id=?`, userID).Scan(&i.MonthlySalary, &i.MonthlySavings, &i.AnnualBonus, &i.UpdatedAt, &i.Version, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		// 旧用户可能只保存过日历。仅读取，不在浏览时执行迁移。
		err = q.QueryRow(`SELECT COALESCE(json_extract(settings,'$.monthly_salary'),0) FROM salary_settings WHERE user_id=?`, userID).Scan(&i.MonthlySalary)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return i, err
		}
		i.BaseSalary = i.MonthlySalary
		i.Options = []OptionGrant{}
		i.Cashflows = []Cashflow{}
		i.ForecastAsOf = time.Now().In(planningZone).Format("2006-01-02")
		return i, nil
	}
	if err != nil {
		return i, err
	}
	var c compensationSettings
	if err = json.Unmarshal([]byte(raw), &c); err != nil {
		return i, err
	}
	i.BonusSettings = c.BonusSettings
	i.ExcludedYears = c.ExcludedYears
	i.Options = c.Options
	i.BaseSalary = i.MonthlySalary
	i.Rates, i.Bonuses = c.Rates, c.Bonuses
	i.MonthlySalary = rateAt(i.BaseSalary, i.Rates, accountToday()[:7])
	// 旧期权在首次保存时固化原批次标识，列表重排后仍能识别同一笔。
	for g, grant := range i.Options {
		for n, b := range grant.Batches {
			if b.ID == "" {
				grant.Batches[n].ID = fmt.Sprintf("legacy-%d-%d", g, n)
			}
		}
	}
	if i.Options == nil {
		i.Options = []OptionGrant{}
	}
	start := time.Now().In(planningZone)
	i.ForecastAsOf = start.Format("2006-01-02")
	i.Cashflows = CompensationEvents(i, start, start.AddDate(100, 0, 0))
	return i, nil
}

// BonusYearSwitch 单独切换一个所属年的全部分期，必须明确指定开关值。
type BonusYearSwitch struct {
	Year    int
	Enabled *bool
}

// switchBonusYear 保留其他年度设置，拒绝变更已有到账或未发放记录的年度。
func switchBonusYear(tx *sql.Tx, userID int64, before Income, change BonusYearSwitch) (Income, error) {
	year := change.Year
	b := before.BonusSettings
	if change.Enabled == nil || year < 1900 || year > 2200 || b == nil || b.Mode == "off" || (b.Mode != "months" && before.AnnualBonus <= 0) || fmt.Sprintf("%04d-12-31", year) < b.WorkStartDate {
		return before, invalid("请检查年终奖规则及所属年度")
	}
	receipts, err := ReadReceipts(tx, userID)
	if err != nil {
		return before, err
	}
	for _, r := range receipts {
		if r.Slip.Kind == "bonus" && r.Slip.EarningYear == year {
			return before, accountConflict("该年度已有到账或未发放记录，无法切换")
		}
	}
	after := before
	after.ExcludedYears = slices.DeleteFunc(slices.Clone(before.ExcludedYears), func(y int) bool { return y == year })
	if !*change.Enabled {
		after.ExcludedYears = append(after.ExcludedYears, year)
		slices.Sort(after.ExcludedYears)
	}
	// 切换过的旧年度恢复统一规则，避免旧例外与开关同时生效。
	after.Bonuses = slices.DeleteFunc(slices.Clone(before.Bonuses), func(p YearBonus) bool { return p.Year == year })
	return storeIncome(tx, userID, after)
}

// IncomePatch 承载收入计划部分更新字段和版本，指针表示字段是否由请求提供。
type IncomePatch struct {
	BonusYear                                  *BonusYearSwitch
	Rates                                      *[]PayRate
	Bonuses                                    *[]YearBonus
	BaseSalary                                 *int64
	BonusSettings                              *BonusSettings
	Options                                    *[]OptionGrant
	Version                                    *int64
	MonthlySalary, MonthlySavings, AnnualBonus *float64
}

// PatchIncome 合并已提供的收入字段，校验并持久化奖金和期权安排。
func PatchIncome(tx *sql.Tx, userID int64, before Income, x IncomePatch) (Income, error) {
	after := before
	settings, err := salaryForIncome(tx, userID, before)
	if err != nil {
		return before, err
	}
	if settings.IncomeSalary != nil || settings.BonusStart != "" {
		return before, &APIError{409, "income_conflict", "请先确认两处收入设置的差异"}
	}
	if x.BonusSettings != nil && !x.BonusSettings.CustomStart && settings.StartDate != nil {
		x.BonusSettings.WorkStartDate = *settings.StartDate
	}
	if x.BonusYear != nil {
		if x.Rates != nil || x.Bonuses != nil || x.BaseSalary != nil || x.MonthlySalary != nil || x.MonthlySavings != nil || x.AnnualBonus != nil || x.BonusSettings != nil || x.Options != nil {
			return before, invalid("请单独提交年度开关")
		}
		return switchBonusYear(tx, userID, before, *x.BonusYear)
	}
	if x.Rates == nil && x.Bonuses == nil && x.BaseSalary == nil && x.MonthlySalary == nil && x.MonthlySavings == nil && x.AnnualBonus == nil && x.BonusSettings == nil && x.Options == nil {
		return after, invalid("至少提供一个收入字段")
	}
	if x.MonthlySalary != nil {
		if x.Rates != nil || x.BaseSalary != nil {
			return before, invalid("请分别修改调薪记录与本月工资")
		}
		amount, e := Money(*x.MonthlySalary, true)
		if e != nil {
			return before, e
		}
		after.setMonthlySalary(amount, false)
	}
	if x.BaseSalary != nil {
		after.BaseSalary = *x.BaseSalary
	}
	if x.Rates != nil {
		after.Rates = *x.Rates
	}
	if x.Bonuses != nil && ((before.BonusSettings != nil && before.BonusSettings.Mode != "") || (x.BonusSettings != nil && x.BonusSettings.Mode != "")) {
		return before, invalid("已使用统一年终奖规则，请刷新页面")
	}
	if x.Bonuses != nil {
		after.Bonuses = *x.Bonuses
		// 防止旧页面重排已确认的分期，造成重复入账。
		receipts, e := ReadReceipts(tx, userID)
		if e != nil {
			return before, e
		}
		plans := func(list []YearBonus) map[int]YearBonus {
			m := map[int]YearBonus{}
			for _, b := range list {
				m[b.Year] = b
			}
			return m
		}
		old, next := plans(before.Bonuses), plans(after.Bonuses)
		for _, r := range receipts {
			y := r.Slip.EarningYear
			if r.Slip.Kind == "bonus" && !reflect.DeepEqual(old[y], next[y]) {
				return before, accountConflict("该年度已有到账记录，请刷新后核对分期计划")
			}
		}
	}
	fields := [] /* 关联输入金额指针和待写入的整数金额字段。 */ struct {
		src *float64
		dst *int64
	}{{x.MonthlySavings, &after.MonthlySavings}, {x.AnnualBonus, &after.AnnualBonus}}
	for _, f := range fields {
		if f.src == nil {
			continue
		}
		n, e := Money(*f.src, true)
		if e != nil {
			return after, e
		}
		*f.dst = n
	}
	if x.BonusSettings != nil {
		after.BonusSettings = x.BonusSettings
		if x.BonusSettings.Mode != "" {
			receipts, e := ReadReceipts(tx, userID)
			if e != nil {
				return before, e
			}
			after.Bonuses = lockedBonuses(before, receipts)
			if x.BonusSettings.Mode == "off" {
				// 停发不再将空的奖金起算日同步到薪资日历。
				after.BonusSettings = &BonusSettings{Mode: "off", CustomStart: true}
			}
			if x.BonusSettings.Mode != "fixed" {
				after.AnnualBonus = 0
			}
		}
	}
	if x.Options != nil {
		after.Options = *x.Options
		seen := map[string]bool{}
		for _, g := range after.Options {
			for n, b := range g.Batches {
				if b.ID == "" {
					b.ID = rand.Text()
					g.Batches[n].ID = b.ID
				}
				if len(b.ID) > 80 || seen[b.ID] {
					return before, invalid("期权批次编号无效或重复")
				}
				seen[b.ID] = true
			}
		}
	}
	if after.AnnualBonus > 0 && after.BonusSettings == nil {
		return after, invalid("年终奖金额大于零时必须提供领取日期与入职日期")
	}
	if err := ValidateCompensation(after.BonusSettings, after.Options); err != nil {
		return after, err
	}
	// 兼容旧客户端改薪，同时使已打开的计薪设置版本失效。
	if x.BonusSettings != nil && after.BonusSettings.CustomStart && settings.StartDate != nil && before.BonusSettings != nil && !before.BonusSettings.CustomStart {
		// 旧入职日可能仅存在于奖金规则中，改用独立日期之前先保留它。
		if _, err = tx.Exec(`INSERT INTO salary_settings(user_id,settings) VALUES(?,json_object('start_date',?))
        ON CONFLICT(user_id) DO UPDATE SET settings=json_set(settings,'$.start_date',?),updated_at=CURRENT_TIMESTAMP`, userID, *settings.StartDate, *settings.StartDate); err != nil {
			return before, err
		}
	}
	if (x.MonthlySalary != nil || x.Rates != nil || x.BaseSalary != nil) && settings.Version > 0 {
		if _, err = tx.Exec(`UPDATE salary_settings SET settings=json_remove(settings,'$.monthly_salary'),updated_at=CURRENT_TIMESTAMP WHERE user_id=?`, userID); err != nil {
			return before, err
		}
	}
	return storeIncome(tx, userID, after)
}

// lockedBonuses 固化已有确认记录的所属年，保留原期次及未领分期，其他年度改用统一规则。
func lockedBonuses(before Income, receipts map[string]Receipt) []YearBonus {
	locked := map[int]bool{}
	for _, r := range receipts {
		if r.Slip.Kind == "bonus" {
			locked[r.Slip.EarningYear] = true
		}
	}
	var plans []YearBonus
	for _, plan := range before.Bonuses {
		if locked[plan.Year] {
			plans = append(plans, plan)
			delete(locked, plan.Year)
		}
	}
	for year := range locked {
		plans = append(plans, before.yearlyBonus(year))
	}
	return plans
}

// storeIncome 在当前事务中写入收入，保留其他收入项及其金额精度。
func storeIncome(tx *sql.Tx, userID int64, after Income) (Income, error) {
	if err := validatePayPlan(after); err != nil {
		return after, err
	}
	raw, err := json.Marshal(compensationSettings{ExcludedYears: after.ExcludedYears, BonusSettings: after.BonusSettings, Options: after.Options, Rates: after.Rates, Bonuses: after.Bonuses})
	if err != nil {
		return after, err
	}
	_, err = tx.Exec(`INSERT INTO income_settings(user_id,monthly_salary,monthly_savings,annual_bonus,compensation) VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET monthly_salary=excluded.monthly_salary,monthly_savings=excluded.monthly_savings,annual_bonus=excluded.annual_bonus,compensation=excluded.compensation,updated_at=CURRENT_TIMESTAMP`, userID, after.BaseSalary, after.MonthlySavings, after.AnnualBonus, string(raw))
	if err != nil {
		return after, err
	}
	return ReadIncome(tx, userID)
}

// GoalItemInput 承载退休目标明细的新增或更新字段，以及用于冲突检查的版本。
type GoalItemInput struct {
	ID                       int64
	Version                  *int64
	Name, Category, Currency *string
	Amount                   *float64
}

// GetGoalItem 按用户和编号读取退休目标明细，不存在时返回业务错误。
func GetGoalItem(q Queryer, userID, id int64) (RetirementItem, error) {
	var x RetirementItem
	err := q.QueryRow(`SELECT id,name,category,amount,currency,version FROM retirement_goal_items WHERE id=? AND user_id=?`, id, userID).Scan(&x.ID, &x.Name, &x.Category, &x.Amount, &x.Currency, &x.Version)
	if errors.Is(err, sql.ErrNoRows) {
		return x, &APIError{404, "not_found", "目标明细不存在"}
	}
	return x, err
}

// WriteGoalItem 合并并校验目标明细字段，在事务中创建或更新明细。
func WriteGoalItem(tx *sql.Tx, userID int64, before RetirementItem, x GoalItemInput, create bool) (RetirementItem, error) {
	after := before
	if x.Name == nil && x.Category == nil && x.Currency == nil && x.Amount == nil {
		return after, invalid("至少提供一个目标明细字段")
	}
	if x.Name != nil {
		after.Name = strings.TrimSpace(*x.Name)
	}
	if x.Category != nil {
		after.Category = strings.TrimSpace(*x.Category)
	}
	if x.Currency != nil {
		after.Currency = strings.ToUpper(strings.TrimSpace(*x.Currency))
	}
	if create && after.Currency == "" {
		after.Currency = "CNY"
	}
	if x.Amount != nil {
		n, e := Money(*x.Amount, false)
		if e != nil {
			return after, e
		}
		after.Amount = n
	}
	if after.Name == "" || len([]rune(after.Name)) > 120 || len([]rune(after.Category)) > 120 || after.Amount <= 0 || !Currency(after.Currency) {
		return after, invalid("目标明细名称、金额或币种无效")
	}
	if create {
		res, err := tx.Exec(`INSERT INTO retirement_goal_items(user_id,name,category,amount,currency) VALUES(?,?,?,?,?)`, userID, after.Name, after.Category, after.Amount, after.Currency)
		if err != nil {
			return after, err
		}
		id, err := res.LastInsertId()
		if err != nil {
			return after, err
		}
		return GetGoalItem(tx, userID, id)
	}
	_, err := tx.Exec(`UPDATE retirement_goal_items SET name=?,category=?,amount=?,currency=? WHERE id=? AND user_id=?`, after.Name, after.Category, after.Amount, after.Currency, before.ID, userID)
	if err != nil {
		return after, err
	}
	return GetGoalItem(tx, userID, before.ID)
}
