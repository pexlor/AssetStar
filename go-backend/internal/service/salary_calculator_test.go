// 薪资日历测试：覆盖税前税后计算、出勤标记、实时进度、发薪计划和输入校验。

package service

import (
	"testing"
	"time"
)

// salaryTestTime 构造上海时区的固定测试时刻。
func salaryTestTime(value string) time.Time {
	parsed, err := time.ParseInLocation("2006-01-02 15:04:05", value, planningZone)
	if err != nil {
		panic(err)
	}
	return parsed
}

// salaryTestSettings 构造与 Swift 基准测试一致的薪资配置。
func salaryTestSettings() SalarySettingsData {
	settings := defaultSalarySettings()
	settings.MonthlySalary = 1_000_000
	start := "2025-01-01"
	settings.StartDate = &start
	settings.Payroll.IsEnabled = true
	settings.Payroll.SocialBaseMode = SalarySocialBaseCustom
	settings.Payroll.SocialBase = 1_000_000
	settings.Payroll.HousingFundBaseMode = SalaryHousingBaseSameAsSocial
	settings.Payroll.HousingFundBase = 1_000_000
	settings.Payroll.PensionPercent = 8
	settings.Payroll.MedicalPercent = 2
	settings.Payroll.UnemploymentPercent = 0.5
	settings.Payroll.HousingFundPercent = 7
	return settings
}

// TestSalaryPayrollBaseCases 验证 Swift 版累计预扣、基数截断和税后快照基准。
func TestSalaryPayrollBaseCases(t *testing.T) {
	settings := salaryTestSettings()
	calc := newSalaryCalculator(settings, nil)
	date := salaryTestTime("2025-03-15 12:00:00")
	payout := calc.projectedPayout(date)
	if payout == nil {
		t.Fatal("missing payout")
	}
	breakdown := calc.netBreakdown(payout)
	if breakdown.Gross != 1_000_000 || breakdown.SocialInsurance != 105_000 || breakdown.HousingFund != 70_000 {
		t.Fatalf("components=%+v", breakdown)
	}
	if breakdown.CumulativeTaxableIncome != 975_000 || breakdown.IncomeTax != 9_750 || breakdown.NetPay != 815_250 {
		t.Fatalf("tax=%+v", breakdown)
	}

	clamped := salaryTestSettings()
	clamped.Payroll.SocialBase = 2_000_000
	clamped.Payroll.SocialBaseMin = 300_000
	clamped.Payroll.SocialBaseMax = 1_500_000
	clamped.Payroll.HousingFundBaseMin = 300_000
	clamped.Payroll.HousingFundBaseMax = 1_500_000
	clampedBreakdown := newSalaryCalculator(clamped, nil).netBreakdown(newSalaryCalculator(clamped, nil).projectedPayout(date))
	if clampedBreakdown.SocialInsurance != 157_500 || clampedBreakdown.HousingFund != 105_000 || clampedBreakdown.CumulativeTaxableIncome != 712_500 || clampedBreakdown.IncomeTax != 7_125 || clampedBreakdown.NetPay != 730_375 {
		t.Fatalf("clamped=%+v", clampedBreakdown)
	}

	snapshot := salarySnapshotFloat{earned: 500_000, dailyTotal: 1_000_000, progress: 0.5, phase: SalaryPhaseWorking, minutesRemaining: 240}
	netSnapshot := calc.netSnapshotFloat(snapshot, payout)
	if salaryRoundFloatCents(netSnapshot.earned) != 407_625 || salaryRoundFloatCents(netSnapshot.dailyTotal) != 815_250 || netSnapshot.progress != 0.5 {
		t.Fatalf("net snapshot=%+v", netSnapshot)
	}
	if got := salaryRoundFloatCents(calc.netWeekEarnings(date)); got != 194_107 {
		t.Fatalf("week net=%d", got)
	}
	items, err := calc.lifetime(nil, Income{}, date, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := calc.summary(date, items).CumulativeNet; got != 2_018_714 {
		t.Fatalf("cumulative net=%d", got)
	}
}

// TestSalaryShanghaiPreset 验证上海社保与公积金使用独立基数上下限且保持两位小数口径。
func TestSalaryShanghaiPreset(t *testing.T) {
	settings := salaryTestSettings()
	settings.MonthlySalary = 3_900_000
	settings.Payroll.City = SalaryCityShanghai
	settings.Payroll.SocialBaseMode = SalarySocialBaseMonthlyGross
	settings.Payroll.HousingFundBaseMode = SalaryHousingBaseSameAsSocial
	calc := newSalaryCalculator(settings, nil)
	date := salaryTestTime("2025-03-15 12:00:00")
	breakdown := calc.netBreakdown(calc.projectedPayout(date))
	if breakdown.SocialInsurance != 387_670 || breakdown.HousingFund != 264_117 || breakdown.IncomeTax != 274_821 || breakdown.NetPay != 2_973_392 {
		t.Fatalf("shanghai=%+v", breakdown)
	}
}

// TestSalaryCalendarKindsAndDayMarks 验证法定节假日、调休补班、加班和时段事假的计薪规则。
func TestSalaryCalendarKindsAndDayMarks(t *testing.T) {
	settings := salaryTestSettings()
	start := "2026-03-01"
	settings.StartDate = &start
	records := map[string]SalaryDayRecord{
		"2026-03-07": {Date: "2026-03-07", Status: SalaryStatusWorkday},
		"2026-03-10": {Date: "2026-03-10", Status: SalaryStatusPersonalLeavePart, LeaveStartMinutes: 14 * 60, LeaveEndMinutes: 16 * 60},
		"2026-03-11": {Date: "2026-03-11", Status: SalaryStatusOff},
		"2026-03-12": {Date: "2026-03-12", Status: SalaryStatusAnnualLeave},
	}
	calc := newSalaryCalculator(settings, records)
	month := salaryMonthStart(salaryTestTime("2026-01-01 00:00:00"))
	days := calc.calendarDays(month, salaryTestTime("2026-01-01 12:00:00"))
	if days[0].Kind != SalaryDayKindHoliday || days[0].HolidayName != "元旦" {
		t.Fatalf("holiday=%+v", days[0])
	}
	if days[3].Kind != SalaryDayKindAdjustedWorkday {
		t.Fatalf("adjusted=%+v", days[3])
	}
	base := calc.baseDailyRate(salaryTestTime("2026-03-10 00:00:00"))
	if calc.fullDayEarnings(salaryTestTime("2026-01-01 00:00:00")) <= 0 {
		t.Fatal("statutory holiday should remain paid")
	}
	if got := calc.fullDayEarnings(salaryTestTime("2026-01-04 00:00:00")); got <= 0 {
		t.Fatal("adjusted workday should pay base rate")
	}
	if got, want := calc.fullDayEarnings(salaryTestTime("2026-03-07 00:00:00")), calc.overtimeDailyRate(salaryTestTime("2026-03-07 00:00:00")); got != want {
		t.Fatalf("overtime day=%f want=%f", got, want)
	}
	if got, want := calc.fullDayEarnings(salaryTestTime("2026-03-10 00:00:00")), base*0.75; got != want {
		t.Fatalf("partial leave=%f want=%f", got, want)
	}
	snapshot := calc.snapshot(salaryTestTime("2026-03-10 15:00:00"))
	if got, want := snapshot.earned, base*0.5; got != want {
		t.Fatalf("partial live earned=%f want=%f", got, want)
	}
	if snapshot.phase != SalaryPhaseLunchBreak {
		t.Fatalf("partial live phase=%s", snapshot.phase)
	}
	if calc.fullDayEarnings(salaryTestTime("2026-03-11 00:00:00")) != 0 {
		t.Fatal("off day should be unpaid")
	}
	if got, want := calc.fullDayEarnings(salaryTestTime("2026-03-12 00:00:00")), base; got != want {
		t.Fatalf("annual leave=%f want=%f", got, want)
	}
	payout := calc.projectedPayout(salaryTestTime("2026-03-15 00:00:00"))
	if payout.overtime != calc.overtimeDailyRate(salaryTestTime("2026-03-07 00:00:00")) || payout.leaveDeduction <= 0 {
		t.Fatalf("payout=%+v", payout)
	}
}

// TestSalaryLiveSnapshotPhases 验证一天内不同时刻的阶段、进度和已赚金额。
func TestSalaryLiveSnapshotPhases(t *testing.T) {
	settings := salaryTestSettings()
	start := "2026-03-01"
	settings.StartDate = &start
	calc := newSalaryCalculator(settings, nil)
	base := calc.baseDailyRate(salaryTestTime("2026-03-10 00:00:00"))
	cases := []struct {
		at       string
		phase    string
		earned   float64
		progress float64
	}{
		{"2026-03-10 08:00:00", SalaryPhaseBeforeWork, 0, 0},
		{"2026-03-10 10:00:00", SalaryPhaseWorking, base * 60 / 480, 60.0 / 480.0},
		{"2026-03-10 12:30:00", SalaryPhaseLunchBreak, base * 180 / 480, 180.0 / 480.0},
		{"2026-03-10 18:30:00", SalaryPhaseAfterWork, base, 1},
	}
	for _, tc := range cases {
		snapshot := calc.snapshot(salaryTestTime(tc.at))
		if snapshot.phase != tc.phase || snapshot.progress < tc.progress-1e-9 || snapshot.progress > tc.progress+1e-9 || snapshot.earned < tc.earned-1e-6 || snapshot.earned > tc.earned+1e-6 {
			t.Fatalf("at %s: %+v", tc.at, snapshot)
		}
	}
	rest := calc.snapshot(salaryTestTime("2026-03-08 10:00:00"))
	if rest.phase != SalaryPhaseRestDay || rest.earned != 0 || rest.dailyTotal != 0 || rest.progress != 1 {
		t.Fatalf("rest day=%+v", rest)
	}
}

// TestSalaryPaydayAndEarlyOff 验证发薪日截断、上一月结算和早下班规则优先级。
func TestSalaryPaydayAndEarlyOff(t *testing.T) {
	settings := salaryTestSettings()
	settings.Payday = 15
	calc := newSalaryCalculator(settings, nil)
	now := salaryTestTime("2025-03-15 09:00:00")
	schedule := calc.payoutSchedule(now)
	if schedule == nil || schedule.upcoming.payday.Format("2006-01-02") != "2025-03-15" || schedule.upcoming.daysRemaining != 0 || schedule.upcoming.payout.cycleStart.Format("2006-01") != "2025-02" {
		t.Fatalf("upcoming=%+v", schedule)
	}
	if schedule.following.payday.Format("2006-01-02") != "2025-04-15" || schedule.following.payout.cycleStart.Format("2006-01") != "2025-03" {
		t.Fatalf("following=%+v", schedule.following)
	}
	settings.Payday = 31
	calc = newSalaryCalculator(settings, nil)
	next, ok := calc.nextPayday(salaryTestTime("2025-02-01 00:00:00"))
	if !ok || next.Format("2006-01-02") != "2025-02-28" {
		t.Fatalf("clamped payday=%v %v", next, ok)
	}
	settings.EarlyOffWeekdays = []SalaryEarlyOffWeekday{{Weekday: 1, EndMinutes: 17 * 60}}
	settings.EarlyOffDates = []SalaryEarlyOffDate{{Date: "2026-03-09", EndMinutes: 16 * 60}}
	calc = newSalaryCalculator(settings, nil)
	if got := calc.effectiveEndMinutes(salaryTestTime("2026-03-09 00:00:00")); got != 16*60 {
		t.Fatalf("date rule=%d", got)
	}
	if got := calc.effectiveEndMinutes(salaryTestTime("2026-03-16 00:00:00")); got != 17*60 {
		t.Fatalf("weekday rule=%d", got)
	}
	settings.EarlyOffDates = []SalaryEarlyOffDate{{Date: "2026-03-09", EndMinutes: 8 * 60}}
	calc = newSalaryCalculator(settings, nil)
	if got := calc.effectiveEndMinutes(salaryTestTime("2026-03-09 00:00:00")); got != settings.WorkStartMinutes {
		t.Fatalf("clamped early off=%d", got)
	}
}

// TestSalarySettingsNormalization 验证配置校验、排序和主单位金额转换。
func TestSalarySettingsNormalization(t *testing.T) {
	input := SalarySettingsInput{
		Version:            ptrInt64(0),
		MonthlySalary:      12000.5,
		WorkStartMinutes:   9 * 60,
		WorkEndMinutes:     18 * 60,
		Breaks:             []SalaryBreakInput{{Name: "午休", StartMinutes: 12 * 60, EndMinutes: 13 * 60}},
		Workdays:           []int{5, 1, 3},
		OvertimeMultiplier: 2,
		EarlyOffWeekdays:   []SalaryEarlyOffWeekdayInput{{Weekday: 5, EndMinutes: 17 * 60}},
		EarlyOffDates:      []SalaryEarlyOffDateInput{{Date: "2026-12-31", EndMinutes: 16 * 60}},
		Payday:             15,
		StartDate:          ptrString("2026-01-01"),
		Payroll: SalaryPayrollInput{
			DisplayNet:               true,
			City:                     SalaryCityCustom,
			SocialBaseMode:           SalarySocialBaseCustom,
			SocialBase:               10000,
			HousingFundBaseMode:      SalaryHousingBaseSameAsSocial,
			HousingFundBase:          10000,
			PensionPercent:           8,
			MedicalPercent:           2,
			UnemploymentPercent:      0.5,
			HousingFundPercent:       7,
			SocialInsuranceStartMode: SalaryInsuranceStartHireMonth,
		},
	}
	data, err := normalizeSalarySettings(input)
	if err != nil {
		t.Fatal(err)
	}
	if data.MonthlySalary != 1_200_050 || len(data.Workdays) != 3 || data.Workdays[0] != 1 || data.Workdays[2] != 5 || *data.StartDate != "2026-01-01" {
		t.Fatalf("normalized=%+v", data)
	}
	bad := input
	bad.WorkStartMinutes = bad.WorkEndMinutes
	if _, err = normalizeSalarySettings(bad); err == nil {
		t.Fatal("invalid work window accepted")
	}
	bad = input
	bad.Payroll.PensionPercent = 99
	if _, err = normalizeSalarySettings(bad); err == nil {
		t.Fatal("invalid insurance percent accepted")
	}
}

// ptrInt64 返回整数指针，便于构造可选版本字段。
func ptrInt64(value int64) *int64 { return &value }

// ptrString 返回字符串指针，便于构造可选日期字段。
func ptrString(value string) *string { return &value }

// TestLifetimeCurrentMonth 验证提前到账替换当月实时预估，未来收入不提前计入。
func TestLifetimeCurrentMonth(t *testing.T) {
	calc := newSalaryCalculator(salaryTestSettings(), nil)
	now := salaryTestTime("2025-03-15 12:00:00")
	income := Income{Bonuses: []YearBonus{{Year: 2025, Mode: "fixed", Amount: 300000, Parts: []BonusPart{{Date: "2025-03-15", Share: 5000}, {Date: "2025-12-30", Share: 5000}}}}}
	items, err := calc.lifetime(nil, income, now, nil)
	if err != nil || len(items) != 4 || netCumulativeEarnings(items) != 2018714+135000 {
		t.Fatal(items, err)
	}
	receipts := map[string]Receipt{
		"salary:2025-03": {Slip: PaySlip{Month: "2025-03", Cashflow: Cashflow{Key: "salary:2025-03", Kind: "salary", Currency: "CNY"}}, Actual: 713000, Received: "2025-03-15"},
		"bonus:2025:2":   {Slip: PaySlip{Cashflow: Cashflow{Key: "bonus:2025:2", Kind: "bonus", Currency: "CNY"}}, Actual: 128000, Received: "2025-03-14"},
	}
	items, err = calc.lifetime(nil, income, now, receipts)
	if err != nil || len(items) != 5 || netCumulativeEarnings(items) != 815250*2+713000+135000+128000 {
		t.Fatal(items, err)
	}
}
