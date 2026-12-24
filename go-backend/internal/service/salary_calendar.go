// 薪资日历业务模型与持久化：保存计薪配置、出勤标记，并组合计算页面数据。

package service

import (
	"database/sql"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"time"
)

const (
	// SalaryStatusWorkday 表示当天标记为加班。
	SalaryStatusWorkday = "workday"
	// SalaryStatusOff 表示当天标记为休息。
	SalaryStatusOff = "off"
	// SalaryStatusAnnualLeave 表示当天为带薪年假。
	SalaryStatusAnnualLeave = "annual_leave"
	// SalaryStatusPersonalLeaveFull 表示当天为全天事假。
	SalaryStatusPersonalLeaveFull = "personal_leave_full"
	// SalaryStatusPersonalLeavePart 表示当天为指定时段事假。
	SalaryStatusPersonalLeavePart = "personal_leave_part"
)

const (
	// SalaryDayKindWorkday 表示标准周一至周五工作日。
	SalaryDayKindWorkday = "workday"
	// SalaryDayKindOvertime 表示额外配置的工作日，按加班倍率计薪。
	SalaryDayKindOvertime = "overtime"
	// SalaryDayKindAdjustedWorkday 表示国务院调休补班日。
	SalaryDayKindAdjustedWorkday = "adjusted_workday"
	// SalaryDayKindHoliday 表示法定节假日。
	SalaryDayKindHoliday = "holiday"
	// SalaryDayKindRest 表示普通休息日。
	SalaryDayKindRest = "rest"
)

const (
	// SalaryPhaseBeforeWork 表示尚未到上班时间。
	SalaryPhaseBeforeWork = "before_work"
	// SalaryPhaseWorking 表示正在工作计薪。
	SalaryPhaseWorking = "working"
	// SalaryPhaseLunchBreak 表示处于休息或事假时段，计时暂停。
	SalaryPhaseLunchBreak = "lunch_break"
	// SalaryPhaseAfterWork 表示已过下班时间。
	SalaryPhaseAfterWork = "after_work"
	// SalaryPhaseRestDay 表示休息日、年假或全天事假。
	SalaryPhaseRestDay = "rest_day"
)

const (
	// SalaryCityCustom 表示使用自定义社保与公积金基数上下限。
	SalaryCityCustom = "custom"
	// SalaryCityShanghai 表示使用内置上海社保与公积金基数上下限。
	SalaryCityShanghai = "shanghai"

	// SalarySocialBaseMonthlyGross 表示按当月应发工资确定社保基数。
	SalarySocialBaseMonthlyGross = "monthly_gross"
	// SalarySocialBaseCustom 表示使用固定社保基数。
	SalarySocialBaseCustom = "custom"

	// SalaryHousingBaseSameAsSocial 表示公积金基数与社保基数输入保持一致。
	SalaryHousingBaseSameAsSocial = "same_as_social_base"
	// SalaryHousingBaseCustom 表示使用固定公积金基数。
	SalaryHousingBaseCustom = "custom"

	// SalaryInsuranceStartHireMonth 表示入职当月开始缴纳社保公积金。
	SalaryInsuranceStartHireMonth = "hire_month"
	// SalaryInsuranceStartNextMonth 表示入职次月开始缴纳社保公积金。
	SalaryInsuranceStartNextMonth = "next_month"
)

const (
	// 上海社保与公积金基数上下限，金额单位为分。
	shanghaiSocialMinMinor      int64 = 738_400
	shanghaiSocialMaxMinor      int64 = 3_692_100
	shanghaiHousingFundMinMinor int64 = 274_000
	shanghaiHousingFundMaxMinor int64 = 3_773_100
	salaryDefaultMonthlyMinor   int64 = 1_000_000
	salaryBasicDeductionMinor   int64 = 500_000
	salaryMinutePerDay                = 24 * 60
)

// SalaryBreak 描述一个不计薪的休息时间段，分钟数从当天零点起算。
type SalaryBreak struct {
	Name         string `json:"name"`
	StartMinutes int    `json:"start_minutes"`
	EndMinutes   int    `json:"end_minutes"`
}

// SalaryEarlyOffWeekday 描述每周固定提前下班的规则，Weekday 使用 1=周一 到 7=周日。
type SalaryEarlyOffWeekday struct {
	Weekday    int `json:"weekday"`
	EndMinutes int `json:"end_minutes"`
}

// SalaryEarlyOffDate 描述指定日期提前下班的规则，优先于每周规则。
type SalaryEarlyOffDate struct {
	Date       string `json:"date"`
	EndMinutes int    `json:"end_minutes"`
}

// SalaryPayroll 描述税后估算所需的社保、公积金、个税和扣除项配置。
type SalaryPayroll struct {
	IsEnabled                bool    `json:"is_enabled"`
	DisplayNet               bool    `json:"display_net"`
	City                     string  `json:"city"`
	SocialBaseMode           string  `json:"social_base_mode"`
	SocialBase               int64   `json:"social_base"`
	SocialBaseMin            int64   `json:"social_base_min"`
	SocialBaseMax            int64   `json:"social_base_max"`
	HousingFundBaseMode      string  `json:"housing_fund_base_mode"`
	HousingFundBase          int64   `json:"housing_fund_base"`
	HousingFundBaseMin       int64   `json:"housing_fund_base_min"`
	HousingFundBaseMax       int64   `json:"housing_fund_base_max"`
	PensionPercent           float64 `json:"pension_percent"`
	MedicalPercent           float64 `json:"medical_percent"`
	MedicalFixedAmount       int64   `json:"medical_fixed_amount"`
	UnemploymentPercent      float64 `json:"unemployment_percent"`
	HousingFundPercent       float64 `json:"housing_fund_percent"`
	SpecialDeductions        int64   `json:"special_deductions"`
	OtherDeductions          int64   `json:"other_deductions"`
	SocialInsuranceStartMode string  `json:"social_insurance_start_mode"`
}

// SalarySettingsData 描述持久化到数据库的薪资日历配置，金额均为最小货币单位。
type SalarySettingsData struct {
	// MonthlySalary 是税前月薪，单位为分。
	MonthlySalary int64 `json:"monthly_salary"`
	// WorkStartMinutes 是上班时间，以当天零点起的分钟数表示。
	WorkStartMinutes int `json:"work_start_minutes"`
	// WorkEndMinutes 是标准下班时间，以当天零点起的分钟数表示。
	WorkEndMinutes int `json:"work_end_minutes"`
	// Breaks 是不计薪的休息时间段。
	Breaks []SalaryBreak `json:"breaks"`
	// Workdays 是每周配置为工作日的星期，1=周一 到 7=周日。
	Workdays []int `json:"workdays"`
	// OvertimeMultiplier 是额外工作日的加班倍率。
	OvertimeMultiplier float64 `json:"overtime_multiplier"`
	// EarlyOffWeekdays 是按星期生效的提前下班规则。
	EarlyOffWeekdays []SalaryEarlyOffWeekday `json:"early_off_weekdays"`
	// EarlyOffDates 是按具体日期生效的提前下班规则，优先于每周规则。
	EarlyOffDates []SalaryEarlyOffDate `json:"early_off_dates"`
	// Payday 是每月发薪日，范围为 1 到 31，短月份自动取月末。
	Payday int `json:"payday"`
	// StartDate 是入职日期；为空时不计入职以来累计收入。
	StartDate *string `json:"start_date"`
	// Payroll 是税后估算配置。
	Payroll SalaryPayroll `json:"payroll"`
}

// SalarySettings 在持久化配置之外附带版本与更新时间，供接口返回。
type SalarySettings struct {
	IncomeVersion int64 `json:"income_version"`
	// 仅在两份旧数据不一致时返回另一个候选值。
	IncomeSalary *int64 `json:"income_salary,omitempty"`
	BonusStart   string `json:"bonus_start,omitempty"`
	Version      int64  `json:"version"`
	UpdatedAt    string `json:"updated_at,omitempty"`
	SalarySettingsData
}

// SalaryPayrollInput 描述税后估算配置的写入字段，金额使用主货币单位。
type SalaryPayrollInput struct {
	IsEnabled                bool    `json:"isEnabled"`
	DisplayNet               bool    `json:"displayNet"`
	City                     string  `json:"city"`
	SocialBaseMode           string  `json:"socialBaseMode"`
	SocialBase               float64 `json:"socialBase"`
	SocialBaseMin            float64 `json:"socialBaseMin"`
	SocialBaseMax            float64 `json:"socialBaseMax"`
	HousingFundBaseMode      string  `json:"housingFundBaseMode"`
	HousingFundBase          float64 `json:"housingFundBase"`
	HousingFundBaseMin       float64 `json:"housingFundBaseMin"`
	HousingFundBaseMax       float64 `json:"housingFundBaseMax"`
	PensionPercent           float64 `json:"pensionPercent"`
	MedicalPercent           float64 `json:"medicalPercent"`
	MedicalFixedAmount       float64 `json:"medicalFixedAmount"`
	UnemploymentPercent      float64 `json:"unemploymentPercent"`
	HousingFundPercent       float64 `json:"housingFundPercent"`
	SpecialDeductions        float64 `json:"specialDeductions"`
	OtherDeductions          float64 `json:"otherDeductions"`
	SocialInsuranceStartMode string  `json:"socialInsuranceStartMode"`
}

// SalaryBreakInput 描述写入请求中的休息时间段，时间以分钟数表示。
type SalaryBreakInput struct {
	Name         string `json:"name"`
	StartMinutes int    `json:"startMinutes"`
	EndMinutes   int    `json:"endMinutes"`
}

// SalaryEarlyOffWeekdayInput 描述写入请求中的每周早下班规则，1=周一 到 7=周日。
type SalaryEarlyOffWeekdayInput struct {
	Weekday    int `json:"weekday"`
	EndMinutes int `json:"endMinutes"`
}

// SalaryEarlyOffDateInput 描述写入请求中的指定日期早下班规则。
type SalaryEarlyOffDateInput struct {
	Date       string `json:"date"`
	EndMinutes int    `json:"endMinutes"`
}

// SalarySettingsInput 描述薪资日历配置的完整写入请求，金额使用主货币单位。
type SalarySettingsInput struct {
	IncomeVersion      *int64                       `json:"incomeVersion"`
	ResolveSalary      bool                         `json:"resolveSalary"`
	ResolveDate        bool                         `json:"resolveDate"`
	KeepBonusDate      bool                         `json:"keepBonusDate"`
	Version            *int64                       `json:"version"`
	MonthlySalary      float64                      `json:"monthlySalary"`
	WorkStartMinutes   int                          `json:"workStartMinutes"`
	WorkEndMinutes     int                          `json:"workEndMinutes"`
	Breaks             []SalaryBreakInput           `json:"breaks"`
	Workdays           []int                        `json:"workdays"`
	OvertimeMultiplier float64                      `json:"overtimeMultiplier"`
	EarlyOffWeekdays   []SalaryEarlyOffWeekdayInput `json:"earlyOffWeekdays"`
	EarlyOffDates      []SalaryEarlyOffDateInput    `json:"earlyOffDates"`
	Payday             int                          `json:"payday"`
	StartDate          *string                      `json:"startDate"`
	Payroll            SalaryPayrollInput           `json:"payroll"`
}

// SalaryDayRecord 表示某天的手工出勤标记及其乐观锁版本。
type SalaryDayRecord struct {
	Date              string `json:"date"`
	Status            string `json:"status"`
	LeaveStartMinutes int    `json:"leave_start_minutes"`
	LeaveEndMinutes   int    `json:"leave_end_minutes"`
	Version           int64  `json:"version"`
}

// SalaryDayInput 描述标记某天出勤状态的写入请求。
type SalaryDayInput struct {
	Version           *int64 `json:"version"`
	Status            string `json:"status"`
	LeaveStartMinutes int    `json:"leaveStartMinutes"`
	LeaveEndMinutes   int    `json:"leaveEndMinutes"`
}

// SalaryCalendarDay 描述日历中的一天及节假日、出勤标记等派生展示信息。
type SalaryCalendarDay struct {
	Date        string           `json:"date"`
	Day         int              `json:"day"`
	Weekday     int              `json:"weekday"`
	Kind        string           `json:"kind"`
	HolidayName string           `json:"holiday_name,omitempty"`
	IsToday     bool             `json:"is_today"`
	Record      *SalaryDayRecord `json:"record"`
}

// SalaryMinuteRange 描述一段以分钟计的日内时间范围。
type SalaryMinuteRange struct {
	StartMinutes int `json:"start_minutes"`
	EndMinutes   int `json:"end_minutes"`
}

// SalarySnapshot 描述某一时刻的当日收入进度和所处阶段。
type SalarySnapshot struct {
	Earned           int64   `json:"earned"`
	DailyTotal       int64   `json:"daily_total"`
	Progress         float64 `json:"progress"`
	Phase            string  `json:"phase"`
	MinutesRemaining int     `json:"minutes_remaining"`
}

// SalaryLiveSchedule 提供前端逐秒刷新当日收入所需的时间段和费率信息，金额单位为分。
type SalaryLiveSchedule struct {
	// Mode 为 live 时前端按秒推进，为 rest 时保持后端返回的静态快照。
	Mode string `json:"mode"`
	// PerSecond 是每秒税前收入，单位为分。
	PerSecond           float64             `json:"per_second"`
	WorkStartMinutes    int                 `json:"work_start_minutes"`
	EffectiveEndMinutes int                 `json:"effective_end_minutes"`
	WorkMinutes         int                 `json:"work_minutes"`
	Breaks              []SalaryMinuteRange `json:"breaks"`
	HasPartialLeave     bool                `json:"has_partial_leave"`
	LeaveStartMinutes   int                 `json:"leave_start_minutes"`
	LeaveEndMinutes     int                 `json:"leave_end_minutes"`
	DailyTotal          int64               `json:"daily_total"`
}

// SalaryPayout 描述一个发薪周期内应发工资的构成。
type SalaryPayout struct {
	Base           int64  `json:"base"`
	Overtime       int64  `json:"overtime"`
	LeaveDeduction int64  `json:"leave_deduction"`
	Total          int64  `json:"total"`
	CycleStart     string `json:"cycle_start"`
	CycleEnd       string `json:"cycle_end"`
}

// SalaryPayrollBreakdown 描述一个发薪周期的税后拆解，金额单位为分。
type SalaryPayrollBreakdown struct {
	Gross                   int64 `json:"gross"`
	SocialInsurance         int64 `json:"social_insurance"`
	HousingFund             int64 `json:"housing_fund"`
	TaxableIncome           int64 `json:"taxable_income"`
	IncomeTax               int64 `json:"income_tax"`
	NetPay                  int64 `json:"net_pay"`
	CumulativeTaxableIncome int64 `json:"cumulative_taxable_income"`
	CumulativeTaxWithheld   int64 `json:"cumulative_tax_withheld"`
}

// SalaryPaydayEntry 描述一次即将发生的发薪安排及其对应工资月份。
type SalaryPaydayEntry struct {
	Payday        string        `json:"payday"`
	DaysRemaining int           `json:"days_remaining"`
	SalaryMonth   string        `json:"salary_month"`
	Payout        *SalaryPayout `json:"payout"`
	NetPay        *int64        `json:"net_pay"`
}

// SalarySummary 描述薪资页面所需的今日、本周、本月、累计和发薪汇总。
type SalarySummary struct {
	Date               string                  `json:"date"`
	Today              SalarySnapshot          `json:"today"`
	TodayNet           SalarySnapshot          `json:"today_net"`
	Live               SalaryLiveSchedule      `json:"live"`
	NetRatio           float64                 `json:"net_ratio"`
	WeekGross          int64                   `json:"week_gross"`
	WeekNet            int64                   `json:"week_net"`
	MonthGross         int64                   `json:"month_gross"`
	MonthNet           int64                   `json:"month_net"`
	CumulativeGross    int64                   `json:"cumulative_gross"`
	CumulativeNet      int64                   `json:"cumulative_net"`
	DaysSinceStart     int                     `json:"days_since_start"`
	PaidDaysInMonth    int                     `json:"paid_days_in_month"`
	AverageDailyGross  int64                   `json:"average_daily_gross"`
	AverageDailyNet    int64                   `json:"average_daily_net"`
	BaseDailyGross     int64                   `json:"base_daily_gross"`
	OvertimeDailyGross int64                   `json:"overtime_daily_gross"`
	Payout             *SalaryPayout           `json:"payout"`
	Payroll            *SalaryPayrollBreakdown `json:"payroll"`
	Paydays            []SalaryPaydayEntry     `json:"paydays"`
}

// SalaryCalendar 汇总薪资页面一次读取所需的配置、月历和实时收入汇总。
type SalaryCalendar struct {
	Lifetime []LifetimeItem     `json:"lifetime"`
	Slips    []PaySlip          `json:"slips"`
	Receipts map[string]Receipt `json:"receipts"`
	Income   Income             `json:"income"`
	// MonthPayout 按正在查看的月份计算，独立于今日的实时汇总。
	MonthPayout *SalaryPayout `json:"month_payout"`
	// Events 只包含本月奖金与期权变现，不参与日薪汇总。
	Events   []Cashflow          `json:"events"`
	Month    string              `json:"month"`
	Settings SalarySettings      `json:"settings"`
	Days     []SalaryCalendarDay `json:"days"`
	Summary  SalarySummary       `json:"summary"`
}

// defaultSalarySettings 构造未保存配置时使用的默认计薪设置。
func defaultSalarySettings() SalarySettingsData {
	return SalarySettingsData{
		MonthlySalary:      0,
		WorkStartMinutes:   9 * 60,
		WorkEndMinutes:     18*60 + 30,
		Breaks:             []SalaryBreak{{Name: "午休", StartMinutes: 12 * 60, EndMinutes: 13 * 60}, {Name: "晚休", StartMinutes: 18 * 60, EndMinutes: 18*60 + 30}},
		Workdays:           []int{1, 2, 3, 4, 5},
		OvertimeMultiplier: 2,
		EarlyOffWeekdays:   []SalaryEarlyOffWeekday{},
		EarlyOffDates:      []SalaryEarlyOffDate{},
		Payday:             15,
		Payroll: SalaryPayroll{
			DisplayNet:               true,
			City:                     SalaryCityCustom,
			SocialBaseMode:           SalarySocialBaseCustom,
			SocialBase:               salaryDefaultMonthlyMinor,
			HousingFundBaseMode:      SalaryHousingBaseSameAsSocial,
			HousingFundBase:          salaryDefaultMonthlyMinor,
			PensionPercent:           8,
			MedicalPercent:           2,
			UnemploymentPercent:      0.5,
			HousingFundPercent:       7,
			SocialInsuranceStartMode: SalaryInsuranceStartHireMonth,
		},
	}
}

// normalizeSalarySettings 校验完整配置并把主货币单位金额转换为最小货币单位。
func normalizeSalarySettings(x SalarySettingsInput) (SalarySettingsData, error) {
	monthly, err := Money(x.MonthlySalary, true)
	if err != nil {
		return SalarySettingsData{}, err
	}
	if x.WorkStartMinutes < 0 || x.WorkStartMinutes >= salaryMinutePerDay || x.WorkEndMinutes < 1 || x.WorkEndMinutes > salaryMinutePerDay || x.WorkStartMinutes >= x.WorkEndMinutes {
		return SalarySettingsData{}, invalid("上下班时间无效")
	}
	if !finiteRange(x.OvertimeMultiplier, 0, 100) {
		return SalarySettingsData{}, invalid("加班倍数无效")
	}
	if x.Payday < 1 || x.Payday > 31 {
		return SalarySettingsData{}, invalid("发薪日必须在 1 到 31 之间")
	}
	breaks := make([]SalaryBreak, 0, len(x.Breaks))
	if len(x.Breaks) > 24 {
		return SalarySettingsData{}, invalid("休息时间段最多 24 个")
	}
	for _, b := range x.Breaks {
		name := strings.TrimSpace(b.Name)
		if name == "" || len([]rune(name)) > 40 || b.StartMinutes < 0 || b.EndMinutes > salaryMinutePerDay || b.StartMinutes >= b.EndMinutes {
			return SalarySettingsData{}, invalid("休息时间段名称或时间无效")
		}
		breaks = append(breaks, SalaryBreak{Name: name, StartMinutes: b.StartMinutes, EndMinutes: b.EndMinutes})
	}
	workdays := make([]int, 0, len(x.Workdays))
	seenWorkday := map[int]bool{}
	for _, weekday := range x.Workdays {
		if weekday < 1 || weekday > 7 || seenWorkday[weekday] {
			return SalarySettingsData{}, invalid("每周工作日无效或重复")
		}
		seenWorkday[weekday] = true
		workdays = append(workdays, weekday)
	}
	sort.Ints(workdays)
	earlyWeekdays := make([]SalaryEarlyOffWeekday, 0, len(x.EarlyOffWeekdays))
	seenEarlyWeekday := map[int]bool{}
	for _, rule := range x.EarlyOffWeekdays {
		if rule.Weekday < 1 || rule.Weekday > 7 || seenEarlyWeekday[rule.Weekday] || rule.EndMinutes < 0 || rule.EndMinutes > salaryMinutePerDay {
			return SalarySettingsData{}, invalid("每周早下班规则无效或重复")
		}
		seenEarlyWeekday[rule.Weekday] = true
		earlyWeekdays = append(earlyWeekdays, SalaryEarlyOffWeekday{Weekday: rule.Weekday, EndMinutes: rule.EndMinutes})
	}
	sort.Slice(earlyWeekdays, func(i, j int) bool { return earlyWeekdays[i].Weekday < earlyWeekdays[j].Weekday })
	if len(x.EarlyOffDates) > 366 {
		return SalarySettingsData{}, invalid("指定日期早下班规则最多 366 条")
	}
	earlyDates := make([]SalaryEarlyOffDate, 0, len(x.EarlyOffDates))
	seenEarlyDate := map[string]bool{}
	for _, rule := range x.EarlyOffDates {
		date := strings.TrimSpace(rule.Date)
		if !validDate(date) || seenEarlyDate[date] || rule.EndMinutes < 0 || rule.EndMinutes > salaryMinutePerDay {
			return SalarySettingsData{}, invalid("指定日期早下班规则无效或重复")
		}
		seenEarlyDate[date] = true
		earlyDates = append(earlyDates, SalaryEarlyOffDate{Date: date, EndMinutes: rule.EndMinutes})
	}
	sort.Slice(earlyDates, func(i, j int) bool { return earlyDates[i].Date < earlyDates[j].Date })
	var startDate *string
	if x.StartDate != nil && strings.TrimSpace(*x.StartDate) != "" {
		value := strings.TrimSpace(*x.StartDate)
		if !validDate(value) {
			return SalarySettingsData{}, invalid("入职日期必须为 YYYY-MM-DD")
		}
		startDate = &value
	}
	payroll, err := normalizeSalaryPayroll(x.Payroll)
	if err != nil {
		return SalarySettingsData{}, err
	}
	return SalarySettingsData{
		MonthlySalary:      monthly,
		WorkStartMinutes:   x.WorkStartMinutes,
		WorkEndMinutes:     x.WorkEndMinutes,
		Breaks:             breaks,
		Workdays:           workdays,
		OvertimeMultiplier: x.OvertimeMultiplier,
		EarlyOffWeekdays:   earlyWeekdays,
		EarlyOffDates:      earlyDates,
		Payday:             x.Payday,
		StartDate:          startDate,
		Payroll:            payroll,
	}, nil
}

// normalizeSalaryPayroll 校验税后估算配置并转换其中的金额字段。
func normalizeSalaryPayroll(x SalaryPayrollInput) (SalaryPayroll, error) {
	if x.City != SalaryCityCustom && x.City != SalaryCityShanghai {
		return SalaryPayroll{}, invalid("社保城市无效")
	}
	if x.SocialBaseMode != SalarySocialBaseMonthlyGross && x.SocialBaseMode != SalarySocialBaseCustom {
		return SalaryPayroll{}, invalid("社保基数模式无效")
	}
	if x.HousingFundBaseMode != SalaryHousingBaseSameAsSocial && x.HousingFundBaseMode != SalaryHousingBaseCustom {
		return SalaryPayroll{}, invalid("公积金基数模式无效")
	}
	if x.SocialInsuranceStartMode != SalaryInsuranceStartHireMonth && x.SocialInsuranceStartMode != SalaryInsuranceStartNextMonth {
		return SalaryPayroll{}, invalid("社保开始时间无效")
	}
	if !finiteRange(x.PensionPercent, 0, 100) || !finiteRange(x.MedicalPercent, 0, 100) || !finiteRange(x.UnemploymentPercent, 0, 100) || !finiteRange(x.HousingFundPercent, 0, 100) || x.PensionPercent+x.MedicalPercent+x.UnemploymentPercent > 100 {
		return SalaryPayroll{}, invalid("社保或公积金比例无效")
	}
	socialBase, err := Money(x.SocialBase, true)
	if err != nil {
		return SalaryPayroll{}, err
	}
	socialMin, err := Money(x.SocialBaseMin, true)
	if err != nil {
		return SalaryPayroll{}, err
	}
	socialMax, err := Money(x.SocialBaseMax, true)
	if err != nil {
		return SalaryPayroll{}, err
	}
	housingBase, err := Money(x.HousingFundBase, true)
	if err != nil {
		return SalaryPayroll{}, err
	}
	housingMin, err := Money(x.HousingFundBaseMin, true)
	if err != nil {
		return SalaryPayroll{}, err
	}
	housingMax, err := Money(x.HousingFundBaseMax, true)
	if err != nil {
		return SalaryPayroll{}, err
	}
	if socialMax > 0 && socialMin > socialMax || housingMax > 0 && housingMin > housingMax {
		return SalaryPayroll{}, invalid("基数下限不能高于上限")
	}
	medicalFixed, err := Money(x.MedicalFixedAmount, true)
	if err != nil {
		return SalaryPayroll{}, err
	}
	special, err := Money(x.SpecialDeductions, true)
	if err != nil {
		return SalaryPayroll{}, err
	}
	other, err := Money(x.OtherDeductions, true)
	if err != nil {
		return SalaryPayroll{}, err
	}
	return SalaryPayroll{
		IsEnabled:                x.IsEnabled,
		DisplayNet:               x.DisplayNet,
		City:                     x.City,
		SocialBaseMode:           x.SocialBaseMode,
		SocialBase:               socialBase,
		SocialBaseMin:            socialMin,
		SocialBaseMax:            socialMax,
		HousingFundBaseMode:      x.HousingFundBaseMode,
		HousingFundBase:          housingBase,
		HousingFundBaseMin:       housingMin,
		HousingFundBaseMax:       housingMax,
		PensionPercent:           x.PensionPercent,
		MedicalPercent:           x.MedicalPercent,
		MedicalFixedAmount:       medicalFixed,
		UnemploymentPercent:      x.UnemploymentPercent,
		HousingFundPercent:       x.HousingFundPercent,
		SpecialDeductions:        special,
		OtherDeductions:          other,
		SocialInsuranceStartMode: x.SocialInsuranceStartMode,
	}, nil
}

// ReadSalarySettings 读取统一的税前工资及日历规则。
func ReadSalarySettings(q Queryer, userID int64) (SalarySettings, error) {
	income, err := ReadIncome(q, userID)
	if err != nil {
		return SalarySettings{}, err
	}
	return salaryForIncome(q, userID, income)
}

// salaryForIncome 在读取时合并旧记录，冲突项保持原值，等用户分别确认。
func salaryForIncome(q Queryer, userID int64, income Income) (SalarySettings, error) {
	s := SalarySettings{IncomeVersion: income.Version, SalarySettingsData: defaultSalarySettings()}
	data := &s.SalarySettingsData
	data.MonthlySalary = income.MonthlySalary
	var raw string
	err := q.QueryRow(`SELECT settings,version,updated_at FROM salary_settings WHERE user_id=?`, userID).Scan(&raw, &s.Version, &s.UpdatedAt)
	if err == nil {
		if err = json.Unmarshal([]byte(raw), data); err != nil {
			return s, err
		}
		if data.MonthlySalary != income.MonthlySalary {
			s.IncomeSalary = &income.MonthlySalary
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return s, err
	}
	if b := income.BonusSettings; b != nil && !b.CustomStart {
		if data.StartDate == nil {
			data.StartDate = &b.WorkStartDate
		} else if *data.StartDate != b.WorkStartDate {
			s.BonusStart = b.WorkStartDate
		}
	}
	if data.Breaks == nil {
		data.Breaks = []SalaryBreak{}
	}
	if data.Workdays == nil {
		data.Workdays = []int{}
	}
	if data.EarlyOffWeekdays == nil {
		data.EarlyOffWeekdays = []SalaryEarlyOffWeekday{}
	}
	if data.EarlyOffDates == nil {
		data.EarlyOffDates = []SalaryEarlyOffDate{}
	}
	return s, nil
}

// SaveSalarySettings 在同一事务保存工资、关联的奖金日期及工作规则，冲突时不写入。
func SaveSalarySettings(tx *sql.Tx, userID int64, input SalarySettingsInput) (SalarySettings, error) {
	income, err := ReadIncome(tx, userID)
	if err != nil {
		return SalarySettings{}, err
	}
	current, err := salaryForIncome(tx, userID, income)
	if err != nil {
		return SalarySettings{}, err
	}
	if (input.IncomeVersion != nil && *input.IncomeVersion != income.Version) ||
		(current.IncomeSalary != nil && !input.ResolveSalary) || (current.BonusStart != "" && !input.ResolveDate) ||
		((current.IncomeSalary != nil || current.BonusStart != "") && input.IncomeVersion == nil) {
		return SalarySettings{}, &APIError{409, "income_conflict", "收入设置有差异，请重新确认"}
	}
	data, err := normalizeSalarySettings(input)
	if err != nil {
		return SalarySettings{}, err
	}
	income.setMonthlySalary(data.MonthlySalary, current.IncomeSalary != nil)
	if b := income.BonusSettings; b != nil && !b.CustomStart {
		if current.BonusStart != "" && input.KeepBonusDate {
			b.CustomStart = true
		} else if data.StartDate != nil {
			b.WorkStartDate = *data.StartDate
		} else if income.AnnualBonus > 0 || b.Mode == "months" {
			return SalarySettings{}, invalid("请先为年终奖设置独立起算日，再清除入职日期")
		} else {
			b.CustomStart = true
		}
	}
	if _, err = storeIncome(tx, userID, income); err != nil {
		return SalarySettings{}, err
	}
	// 月薪仅写入 income_settings，日历不再保存另一份工资。
	raw, err := json.Marshal(data)
	if err != nil {
		return SalarySettings{}, err
	}
	if _, err = tx.Exec(`INSERT INTO salary_settings(user_id,settings) VALUES(?,json_remove(?,'$.monthly_salary')) ON CONFLICT(user_id) DO UPDATE SET settings=excluded.settings,updated_at=CURRENT_TIMESTAMP`, userID, string(raw)); err != nil {
		return SalarySettings{}, err
	}
	return ReadSalarySettings(tx, userID)
}

// GetSalaryDay 读取某天的手工出勤标记，不存在时返回 nil。
func GetSalaryDay(q Queryer, userID int64, date string) (*SalaryDayRecord, error) {
	var record SalaryDayRecord
	err := q.QueryRow(`SELECT date,day_status,leave_start_minutes,leave_end_minutes,version FROM salary_day_records WHERE user_id=? AND date=?`, userID, date).Scan(&record.Date, &record.Status, &record.LeaveStartMinutes, &record.LeaveEndMinutes, &record.Version)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &record, nil
}

// ListSalaryDays 读取用户的全部手工出勤标记，按日期升序排列。
func ListSalaryDays(q Queryer, userID int64) (map[string]SalaryDayRecord, error) {
	rows, err := q.Query(`SELECT date,day_status,leave_start_minutes,leave_end_minutes,version FROM salary_day_records WHERE user_id=? ORDER BY date`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	records := map[string]SalaryDayRecord{}
	for rows.Next() {
		var record SalaryDayRecord
		if err = rows.Scan(&record.Date, &record.Status, &record.LeaveStartMinutes, &record.LeaveEndMinutes, &record.Version); err != nil {
			return nil, err
		}
		records[record.Date] = record
	}
	return records, rows.Err()
}

// normalizeSalaryDayInput 校验出勤状态和时段事假范围，并返回可直接持久化的值。
func normalizeSalaryDayInput(x SalaryDayInput) (string, int, int, error) {
	switch x.Status {
	case SalaryStatusWorkday, SalaryStatusOff, SalaryStatusAnnualLeave, SalaryStatusPersonalLeaveFull:
		return x.Status, 0, 0, nil
	case SalaryStatusPersonalLeavePart:
		if x.LeaveStartMinutes < 0 || x.LeaveEndMinutes > salaryMinutePerDay || x.LeaveStartMinutes >= x.LeaveEndMinutes {
			return "", 0, 0, invalid("事假开始和结束时间无效")
		}
		return x.Status, x.LeaveStartMinutes, x.LeaveEndMinutes, nil
	default:
		return "", 0, 0, invalid("出勤状态无效")
	}
}

// ValidateSalaryDate 校验出勤标记日期必须为有效的 YYYY-MM-DD 格式。
func ValidateSalaryDate(date string) error {
	if !validDate(date) {
		return invalid("日期必须为 YYYY-MM-DD")
	}
	return nil
}

// SaveSalaryDay 在事务中创建或更新某天的出勤标记。
func SaveSalaryDay(tx *sql.Tx, userID int64, date string, input SalaryDayInput) (*SalaryDayRecord, error) {
	if err := ValidateSalaryDate(date); err != nil {
		return nil, err
	}
	status, start, end, err := normalizeSalaryDayInput(input)
	if err != nil {
		return nil, err
	}
	if _, err = tx.Exec(`INSERT INTO salary_day_records(user_id,date,day_status,leave_start_minutes,leave_end_minutes) VALUES(?,?,?,?,?) ON CONFLICT(user_id,date) DO UPDATE SET day_status=excluded.day_status,leave_start_minutes=excluded.leave_start_minutes,leave_end_minutes=excluded.leave_end_minutes,updated_at=CURRENT_TIMESTAMP`, userID, date, status, start, end); err != nil {
		return nil, err
	}
	return GetSalaryDay(tx, userID, date)
}

// DeleteSalaryDay 在事务中删除某天的出勤标记。
func DeleteSalaryDay(tx *sql.Tx, userID int64, date string) error {
	if err := ValidateSalaryDate(date); err != nil {
		return err
	}
	_, err := tx.Exec(`DELETE FROM salary_day_records WHERE user_id=? AND date=?`, userID, date)
	return err
}

// ReadSalaryCalendar 读取配置和出勤标记，生成指定月份月历与当前时刻的收入汇总。
func ReadSalaryCalendar(q Queryer, userID int64, month string, now time.Time) (SalaryCalendar, error) {
	income, err := ReadIncome(q, userID)
	if err != nil {
		return SalaryCalendar{}, err
	}
	settings, err := salaryForIncome(q, userID, income)
	if err != nil {
		return SalaryCalendar{}, err
	}
	records, err := ListSalaryDays(q, userID)
	if err != nil {
		return SalaryCalendar{}, err
	}
	now = now.In(planningZone)
	monthStart, err := salaryMonthStartFromKey(month, now)
	if err != nil {
		return SalaryCalendar{}, err
	}
	calc := newSalaryCalculator(settings.SalarySettingsData, records)
	calc.base, calc.rates = income.BaseSalary, income.Rates
	receipts, err := ReadReceipts(q, userID)
	if err != nil {
		return SalaryCalendar{}, err
	}
	lifetime, err := calc.lifetime(q, income, now, receipts)
	if err != nil {
		return SalaryCalendar{}, err
	}
	return SalaryCalendar{
		Lifetime: lifetime,
		Receipts: receipts, Slips: calc.annualSlips(income, monthStart.Year(), now, receipts),
		Income:      income,
		MonthPayout: salaryPayoutFromFloat(calc.projectedPayout(monthStart)),
		Events:      CompensationEvents(income, monthStart.AddDate(0, 0, -1), monthStart.AddDate(0, 1, -1)),
		Month:       monthStart.Format("2006-01"),
		Settings:    settings,
		Days:        calc.calendarDays(monthStart, now),
		Summary:     calc.summary(now, lifetime),
	}, nil
}
