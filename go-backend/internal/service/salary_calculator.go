// 薪资计算器：按计薪配置、出勤标记和节假日表计算实时收入、发薪计划与税后拆解。

package service

import (
	"math"
	"strconv"
	"time"
)

const (
	// salaryLiveModeLive 表示当前日期需要前端按秒推进收入。
	salaryLiveModeLive = "live"
	// salaryLiveModeRest 表示当前日期不随时间变化，直接使用后端快照。
	salaryLiveModeRest = "rest"
)

// salaryCalculator 持有一次薪资计算所需的配置、出勤记录、节假日表和入职日期。
type salaryCalculator struct {
	base      int64
	rates     []PayRate
	settings  SalarySettingsData
	records   map[string]SalaryDayRecord
	holidays  salaryHolidayTable
	startDate *time.Time
}

// salarySnapshotFloat 保存以分为单位的未取整快照，避免逐秒累计时丢失精度。
type salarySnapshotFloat struct {
	earned           float64
	dailyTotal       float64
	progress         float64
	phase            string
	minutesRemaining int
}

// salaryPayoutFloat 保存以分为单位的未取整发薪周期构成。
type salaryPayoutFloat struct {
	base           float64
	overtime       float64
	leaveDeduction float64
	total          float64
	cycleStart     time.Time
	cycleEnd       time.Time
}

// salaryContribution 保存单月个人社保与公积金金额，单位为分。
type salaryContribution struct {
	social  int64
	housing int64
}

// salaryTaxTotals 保存累计预扣法所需的累计应纳税所得额和累计已预扣税。
type salaryTaxTotals struct {
	cumulativeTaxable  int64
	cumulativeWithheld float64
}

// salaryPaydayFloat 保存一次发薪安排及其对应工资周期的未取整金额。
type salaryPaydayFloat struct {
	payday        time.Time
	daysRemaining int
	payout        *salaryPayoutFloat
}

// salaryPayoutScheduleFloat 保存最近两次发薪安排。
type salaryPayoutScheduleFloat struct {
	upcoming  salaryPaydayFloat
	following salaryPaydayFloat
}

// newSalaryCalculator 构造工资计算器，并预先解析入职日期。
func newSalaryCalculator(settings SalarySettingsData, records map[string]SalaryDayRecord) *salaryCalculator {
	if records == nil {
		records = map[string]SalaryDayRecord{}
	}
	var startDate *time.Time
	if settings.StartDate != nil {
		if parsed, ok := salaryParseDate(*settings.StartDate); ok {
			startDate = &parsed
		}
	}
	return &salaryCalculator{
		settings:  settings,
		records:   records,
		holidays:  defaultSalaryHolidayTable,
		startDate: startDate,
	}
}

// salaryMonthStartFromKey 解析 YYYY-MM 月份；为空时返回当前月份，并校验格式严格有效。
func salaryMonthStartFromKey(month string, now time.Time) (time.Time, error) {
	now = now.In(planningZone)
	if month == "" {
		return salaryMonthStart(now), nil
	}
	parsed, err := time.ParseInLocation("2006-01", month, planningZone)
	if err != nil || len(month) != 7 || parsed.Format("2006-01") != month {
		return time.Time{}, invalid("月份必须为 YYYY-MM")
	}
	return parsed, nil
}

// salaryDateOnly 返回指定时刻在上海时区的当天零点。
func salaryDateOnly(t time.Time) time.Time {
	t = t.In(planningZone)
	return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, planningZone)
}

// salaryMonthStart 返回指定时刻所在月份的月初零点。
func salaryMonthStart(t time.Time) time.Time {
	t = t.In(planningZone)
	return time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, planningZone)
}

// salaryDateKey 将日期格式化为 YYYY-MM-DD。
func salaryDateKey(t time.Time) string {
	return t.In(planningZone).Format("2006-01-02")
}

// salaryParseDate 严格解析 YYYY-MM-DD 日期。
func salaryParseDate(value string) (time.Time, bool) {
	if len(value) != 10 {
		return time.Time{}, false
	}
	parsed, err := time.ParseInLocation("2006-01-02", value, planningZone)
	return parsed, err == nil
}

// salaryWeekday 返回周一为 1、周日为 7 的星期编号。
func salaryWeekday(date time.Time) int {
	weekday := int(date.In(planningZone).Weekday())
	if weekday == 0 {
		return 7
	}
	return weekday
}

// salarySameDay 判断两个时刻是否落在上海时区的同一天。
func salarySameDay(a, b time.Time) bool {
	return salaryDateKey(a) == salaryDateKey(b)
}

// salaryDaysBetween 计算两个日期相差的自然日天数，避免夏令时影响。
func salaryDaysBetween(from, to time.Time) int {
	from = from.In(planningZone)
	to = to.In(planningZone)
	start := time.Date(from.Year(), from.Month(), from.Day(), 0, 0, 0, 0, time.UTC)
	end := time.Date(to.Year(), to.Month(), to.Day(), 0, 0, 0, 0, time.UTC)
	return int(end.Sub(start) / (24 * time.Hour))
}

// salaryCentsFromYuan 将元金额按两位小数转换为分，与 Swift 端 String(format: "%.2f") 口径一致。
func salaryCentsFromYuan(value float64) int64 {
	formatted := strconv.FormatFloat(value, 'f', 2, 64)
	parsed, err := strconv.ParseFloat(formatted, 64)
	if err != nil {
		return int64(math.Round(value * 100))
	}
	return int64(math.Round(parsed * 100))
}

// salaryRoundFloatCents 将未取整的“分”金额转换为整数分。
func salaryRoundFloatCents(value float64) int64 {
	return salaryCentsFromYuan(value / 100)
}

// salarySnapshotFromFloat 将未取整快照转换为接口返回的整数分快照。
func salarySnapshotFromFloat(snapshot salarySnapshotFloat) SalarySnapshot {
	return SalarySnapshot{
		Earned:           salaryRoundFloatCents(snapshot.earned),
		DailyTotal:       salaryRoundFloatCents(snapshot.dailyTotal),
		Progress:         snapshot.progress,
		Phase:            snapshot.phase,
		MinutesRemaining: snapshot.minutesRemaining,
	}
}

// salaryPayoutFromFloat 将未取整发薪周期转换为接口返回的整数分结构。
func salaryPayoutFromFloat(payout *salaryPayoutFloat) *SalaryPayout {
	if payout == nil {
		return nil
	}
	return &SalaryPayout{
		Base:           salaryRoundFloatCents(payout.base),
		Overtime:       salaryRoundFloatCents(payout.overtime),
		LeaveDeduction: salaryRoundFloatCents(payout.leaveDeduction),
		Total:          salaryRoundFloatCents(payout.total),
		CycleStart:     salaryDateKey(payout.cycleStart),
		CycleEnd:       salaryDateKey(payout.cycleEnd),
	}
}

// record 返回指定日期的手工出勤标记，不存在时返回 nil。
func (c *salaryCalculator) record(date time.Time) *SalaryDayRecord {
	if record, ok := c.records[salaryDateKey(date)]; ok {
		copy := record
		return &copy
	}
	return nil
}

// isConfiguredWorkday 判断日期的星期是否被配置为工作日。
func (c *salaryCalculator) isConfiguredWorkday(date time.Time) bool {
	weekday := salaryWeekday(date)
	for _, configured := range c.settings.Workdays {
		if configured == weekday {
			return true
		}
	}
	return false
}

// isStandardWorkday 判断日期是否为标准周一至周五工作日。
func (c *salaryCalculator) isStandardWorkday(date time.Time) bool {
	weekday := salaryWeekday(date)
	return weekday >= 1 && weekday <= 5
}

// standardWorkdaysInMonth 统计当月周一至周五的天数，它是月薪折算日薪的固定除数。
func (c *salaryCalculator) standardWorkdaysInMonth(date time.Time) int {
	start := salaryMonthStart(date)
	next := start.AddDate(0, 1, 0)
	count := 0
	for day := start; day.Before(next); day = day.AddDate(0, 0, 1) {
		if c.isStandardWorkday(day) {
			count++
		}
	}
	return count
}

// baseDailyRate 返回指定日期所在月份的基础日薪，单位为分。
func (c *salaryCalculator) baseDailyRate(date time.Time) float64 {
	days := c.standardWorkdaysInMonth(date)
	if days <= 0 {
		return 0
	}
	return c.monthlyRate(date) / float64(days)
}

// overtimeDailyRate 返回指定日期所在月份的加班日薪，单位为分。
func (c *salaryCalculator) overtimeDailyRate(date time.Time) float64 {
	return c.baseDailyRate(date) * c.settings.OvertimeMultiplier
}

// baseEarnings 返回某天由基础月薪覆盖的金额，仅周一至周五计薪。
func (c *salaryCalculator) baseEarnings(date time.Time) float64 {
	if c.isStandardWorkday(date) {
		return c.baseDailyRate(date)
	}
	return 0
}

// dailyRate 返回配置工作日对应的日薪；额外工作日使用加班倍率。
func (c *salaryCalculator) dailyRate(date time.Time) float64 {
	if !c.isConfiguredWorkday(date) {
		return 0
	}
	if c.isStandardWorkday(date) {
		return c.baseDailyRate(date)
	}
	return c.overtimeDailyRate(date)
}

// overtimeEarnings 返回额外工作日的加班工资，显式加班标记优先。
func (c *salaryCalculator) overtimeEarnings(date time.Time) float64 {
	if record := c.record(date); record != nil {
		if record.Status == SalaryStatusWorkday {
			return c.overtimeDailyRate(date)
		}
		return 0
	}
	if !c.isConfiguredWorkday(date) || c.isStandardWorkday(date) {
		return 0
	}
	return c.overtimeDailyRate(date)
}

// shiftRate 返回某天实际可计薪的日费率，包含国务院调休补班。
func (c *salaryCalculator) shiftRate(date time.Time) float64 {
	if rate := c.dailyRate(date); rate > 0 {
		return rate
	}
	if c.holidays.isAdjustedWorkday(salaryDateKey(date)) {
		return c.baseDailyRate(date)
	}
	return 0
}

// breakMinutes 返回休息时间段在当天零点起的起止分钟数。
func breakMinutes(brk SalaryBreak) (int, int) {
	return brk.StartMinutes, brk.EndMinutes
}

// workMinutesUntil 计算从上班时间到指定结束时间之间扣除休息段后的净工作分钟数。
func (c *salaryCalculator) workMinutesUntil(endMinutes int) int {
	start := c.settings.WorkStartMinutes
	window := endMinutes - start
	if window < 0 {
		window = 0
	}
	for _, brk := range c.settings.Breaks {
		brkStart, brkEnd := breakMinutes(brk)
		overlapStart := maxInt(brkStart, start)
		overlapEnd := minInt(brkEnd, endMinutes)
		if overlapEnd > overlapStart {
			window -= overlapEnd - overlapStart
		}
	}
	if window < 0 {
		return 0
	}
	return window
}

// workMinutesOn 返回指定日期按提前下班规则调整后的净工作分钟数。
func (c *salaryCalculator) workMinutesOn(date time.Time) int {
	return c.workMinutesUntil(c.effectiveEndMinutes(date))
}

// effectiveEndMinutes 返回指定日期的实际下班时间，指定日期规则优先于每周规则。
func (c *salaryCalculator) effectiveEndMinutes(date time.Time) int {
	clamp := func(value int) int {
		if value < c.settings.WorkStartMinutes {
			return c.settings.WorkStartMinutes
		}
		if value > c.settings.WorkEndMinutes {
			return c.settings.WorkEndMinutes
		}
		return value
	}
	dateKey := salaryDateKey(date)
	for _, rule := range c.settings.EarlyOffDates {
		if rule.Date == dateKey {
			return clamp(rule.EndMinutes)
		}
	}
	weekday := salaryWeekday(date)
	for _, rule := range c.settings.EarlyOffWeekdays {
		if rule.Weekday == weekday {
			return clamp(rule.EndMinutes)
		}
	}
	return c.settings.WorkEndMinutes
}

// fullDayEarnings 返回某天的全天计薪金额，考虑手工出勤标记和提前下班规则。
func (c *salaryCalculator) fullDayEarnings(date time.Time) float64 {
	shift := c.shiftRate(date)
	if record := c.record(date); record != nil {
		switch record.Status {
		case SalaryStatusWorkday:
			return c.overtimeDailyRate(date)
		case SalaryStatusAnnualLeave:
			return c.baseDailyRate(date)
		case SalaryStatusOff, SalaryStatusPersonalLeaveFull:
			return 0
		case SalaryStatusPersonalLeavePart:
			if shift <= 0 {
				return 0
			}
			end := c.effectiveEndMinutes(date)
			dayWorkMinutes := c.workMinutesOn(date)
			overlap := maxInt(0, minInt(record.LeaveEndMinutes, end)-maxInt(record.LeaveStartMinutes, c.settings.WorkStartMinutes))
			overlap = minInt(overlap, dayWorkMinutes)
			return shift * float64(maxInt(0, dayWorkMinutes-overlap)) / float64(maxInt(1, dayWorkMinutes))
		}
	}
	return shift
}

// snapshot 返回指定时刻的当日实时收入快照，金额单位为未取整的分。
func (c *salaryCalculator) snapshot(now time.Time) salarySnapshotFloat {
	now = now.In(planningZone)
	dayRate := c.shiftRate(now)
	if record := c.record(now); record != nil {
		switch record.Status {
		case SalaryStatusOff, SalaryStatusPersonalLeaveFull:
			return salarySnapshotFloat{progress: 1, phase: SalaryPhaseRestDay}
		case SalaryStatusAnnualLeave:
			paid := c.baseDailyRate(now)
			return salarySnapshotFloat{earned: paid, dailyTotal: paid, progress: 1, phase: SalaryPhaseRestDay}
		case SalaryStatusPersonalLeavePart:
			return c.workingSnapshot(now, true, record.LeaveStartMinutes, record.LeaveEndMinutes)
		}
	} else if dayRate <= 0 {
		return salarySnapshotFloat{progress: 1, phase: SalaryPhaseRestDay}
	}
	return c.workingSnapshot(now, false, 0, 0)
}

// workingSnapshot 计算工作日的实时收入、进度和所处阶段。
func (c *salaryCalculator) workingSnapshot(now time.Time, hasExtraUnpaid bool, leaveStart, leaveEnd int) salarySnapshotFloat {
	now = now.In(planningZone)
	dayMinutes := now.Hour()*60 + now.Minute()
	daySeconds := float64(dayMinutes*60 + now.Second())
	start := c.settings.WorkStartMinutes
	end := c.effectiveEndMinutes(now)

	effectiveRate := c.shiftRate(now)
	if record := c.record(now); record != nil && record.Status == SalaryStatusWorkday {
		effectiveRate = c.overtimeDailyRate(now)
	}
	dayWorkMinutes := c.workMinutesOn(now)
	perMinute := 0.0
	if dayWorkMinutes > 0 {
		perMinute = effectiveRate / float64(dayWorkMinutes)
	}
	perSecond := perMinute / 60

	unpaidMinutes := 0
	if hasExtraUnpaid {
		unpaidMinutes = maxInt(0, minInt(leaveEnd, end)-maxInt(leaveStart, start))
	}
	workedSeconds := c.workedSeconds(daySeconds, end, hasExtraUnpaid, leaveStart, leaveEnd)
	dailyTotal := effectiveRate * float64(maxInt(0, dayWorkMinutes-unpaidMinutes)) / float64(maxInt(1, dayWorkMinutes))
	earned := perSecond * workedSeconds
	progress := 0.0
	if dayWorkMinutes > 0 {
		progress = workedSeconds / (float64(dayWorkMinutes) * 60)
	}

	phase := SalaryPhaseWorking
	switch {
	case dayMinutes < start:
		phase = SalaryPhaseBeforeWork
	case dayMinutes >= end:
		phase = SalaryPhaseAfterWork
	case c.isInBreak(dayMinutes, end):
		phase = SalaryPhaseLunchBreak
	case hasExtraUnpaid && dayMinutes >= leaveStart && dayMinutes < leaveEnd:
		phase = SalaryPhaseLunchBreak
	}
	return salarySnapshotFloat{
		earned:           earned,
		dailyTotal:       dailyTotal,
		progress:         progress,
		phase:            phase,
		minutesRemaining: maxInt(0, end-dayMinutes),
	}
}

// workedSeconds 计算截至当前时刻的已工作秒数，扣除休息时间段与时段事假。
func (c *salaryCalculator) workedSeconds(daySeconds float64, endMinutes int, hasExtraUnpaid bool, leaveStart, leaveEnd int) float64 {
	start := float64(c.settings.WorkStartMinutes) * 60
	end := float64(endMinutes) * 60
	if daySeconds <= start {
		return 0
	}
	capped := math.Min(daySeconds, end)
	worked := capped - start
	for _, brk := range c.settings.Breaks {
		brkStart, brkEnd := breakMinutes(brk)
		worked -= math.Max(0, math.Min(capped, float64(brkEnd)*60)-math.Max(start, float64(brkStart)*60))
	}
	if hasExtraUnpaid {
		worked -= math.Max(0, math.Min(capped, float64(leaveEnd)*60)-math.Max(start, float64(leaveStart)*60))
	}
	return math.Max(0, worked)
}

// isInBreak 判断当前分钟是否落在当天有效下班时间之前的某个休息时段内。
func (c *salaryCalculator) isInBreak(dayMinutes, endMinutes int) bool {
	for _, brk := range c.settings.Breaks {
		brkStart, brkEnd := breakMinutes(brk)
		if brkEnd <= endMinutes && dayMinutes >= brkStart && dayMinutes < brkEnd {
			return true
		}
	}
	return false
}

// payCycle 返回指定日期所在自然月的起止日期。
func (c *salaryCalculator) payCycle(date time.Time) (time.Time, time.Time) {
	start := salaryMonthStart(date)
	return start, start.AddDate(0, 1, -1)
}

// payoutCycleForPayday 返回某次发薪日结算的工资月份，默认发薪日发放上一个自然月工资。
func (c *salaryCalculator) payoutCycleForPayday(payday time.Time) (time.Time, time.Time) {
	previous := salaryMonthStart(payday).AddDate(0, -1, 0)
	return c.payCycle(previous)
}

// nextPayday 返回不早于指定日期的最近一次发薪日，短月份自动截断到月末。
func (c *salaryCalculator) nextPayday(onOrAfter time.Time) (time.Time, bool) {
	if c.settings.Payday < 1 || c.settings.Payday > 31 {
		return time.Time{}, false
	}
	date := salaryDateOnly(onOrAfter)
	month := salaryMonthStart(date)
	for range 3 {
		lastDay := time.Date(month.Year(), month.Month()+1, 0, 0, 0, 0, 0, planningZone).Day()
		day := minInt(c.settings.Payday, lastDay)
		candidate := time.Date(month.Year(), month.Month(), day, 0, 0, 0, 0, planningZone)
		if !candidate.Before(date) {
			return candidate, true
		}
		month = month.AddDate(0, 1, 0)
	}
	return time.Time{}, false
}

// projectedPayout 返回指定日期所在自然月的预计应发工资构成。
func (c *salaryCalculator) projectedPayout(date time.Time) *salaryPayoutFloat {
	cycleStart, cycleEnd := c.payCycle(date)
	return c.projectedPayoutForCycle(cycleStart, cycleEnd)
}

// projectedPayoutForCycle 计算指定自然月的预计应发工资构成。
func (c *salaryCalculator) projectedPayoutForCycle(cycleStart, cycleEnd time.Time) *salaryPayoutFloat {
	var overtime, leaveDeduction float64
	for day := cycleStart; !day.After(cycleEnd); day = day.AddDate(0, 0, 1) {
		if c.startDate != nil && day.Before(*c.startDate) {
			leaveDeduction += c.baseEarnings(day)
			continue
		}
		if record := c.record(day); record != nil {
			switch record.Status {
			case SalaryStatusWorkday:
				overtime += c.overtimeDailyRate(day)
			case SalaryStatusOff, SalaryStatusPersonalLeaveFull:
				leaveDeduction += c.baseEarnings(day)
			case SalaryStatusAnnualLeave:
				// 年假带薪，不调整当月应发工资。
			case SalaryStatusPersonalLeavePart:
				end := c.effectiveEndMinutes(day)
				dayWorkMinutes := c.workMinutesOn(day)
				overlap := maxInt(0, minInt(record.LeaveEndMinutes, end)-maxInt(record.LeaveStartMinutes, c.settings.WorkStartMinutes))
				overlap = minInt(overlap, dayWorkMinutes)
				leaveDeduction += c.baseEarnings(day) * float64(overlap) / float64(maxInt(1, dayWorkMinutes))
			}
		} else {
			overtime += c.overtimeEarnings(day)
		}
	}
	base := c.monthlyRate(cycleStart)
	total := math.Max(0, base-leaveDeduction+overtime)
	return &salaryPayoutFloat{
		base:           base,
		overtime:       overtime,
		leaveDeduction: leaveDeduction,
		total:          total,
		cycleStart:     cycleStart,
		cycleEnd:       cycleEnd,
	}
}

// payoutSchedule 返回最近两次发薪安排，包含对应工资月份和预计金额。
func (c *salaryCalculator) payoutSchedule(now time.Time) *salaryPayoutScheduleFloat {
	today := salaryDateOnly(now)
	payday, ok := c.nextPayday(today)
	if !ok {
		return nil
	}
	entries := make([]salaryPaydayFloat, 0, 2)
	for range 2 {
		cycleStart, cycleEnd := c.payoutCycleForPayday(payday)
		entries = append(entries, salaryPaydayFloat{
			payday:        payday,
			daysRemaining: salaryDaysBetween(today, payday),
			payout:        c.projectedPayoutForCycle(cycleStart, cycleEnd),
		})
		next, ok := c.nextPayday(payday.AddDate(0, 0, 1))
		if !ok {
			return nil
		}
		payday = next
	}
	return &salaryPayoutScheduleFloat{upcoming: entries[0], following: entries[1]}
}

// cumulativeEarnings 返回入职日期至当前时刻的税前累计收入。
func (c *salaryCalculator) cumulativeEarnings(now time.Time) float64 {
	if c.startDate == nil {
		return 0
	}
	today := salaryDateOnly(now)
	if c.startDate.After(today) {
		return 0
	}
	total := 0.0
	for day := *c.startDate; day.Before(today); day = day.AddDate(0, 0, 1) {
		total += c.fullDayEarnings(day)
	}
	return total + c.snapshot(now).earned
}

// daysSinceStart 返回入职日期至今天经过的天数，未配置或尚未入职时返回 0。
func (c *salaryCalculator) daysSinceStart(now time.Time) int {
	if c.startDate == nil {
		return 0
	}
	today := salaryDateOnly(now)
	if c.startDate.After(today) {
		return 0
	}
	return salaryDaysBetween(*c.startDate, today)
}

// sumEarnings 累加指定日期区间内的税前收入，今天使用实时快照。
func (c *salaryCalculator) sumEarnings(from, through, now time.Time) float64 {
	total := 0.0
	for day := from; !day.After(through); day = day.AddDate(0, 0, 1) {
		if salarySameDay(day, now) {
			total += c.snapshot(now).earned
		} else {
			total += c.fullDayEarnings(day)
		}
	}
	return total
}

// weekEarnings 返回本周一至当前时刻的税前收入。
func (c *salaryCalculator) weekEarnings(now time.Time) float64 {
	today := salaryDateOnly(now)
	weekday := salaryWeekday(today)
	start := today.AddDate(0, 0, -(weekday - 1))
	return c.sumEarnings(start, today, now)
}

// monthEarnings 返回本月月初至当前时刻的税前收入。
func (c *salaryCalculator) monthEarnings(now time.Time) float64 {
	return c.sumEarnings(salaryMonthStart(now), salaryDateOnly(now), now)
}

// paidDaysInMonth 统计本月截至今天有税前收入的天数。
func (c *salaryCalculator) paidDaysInMonth(now time.Time) int {
	today := salaryDateOnly(now)
	count := 0
	for day := salaryMonthStart(now); !day.After(today); day = day.AddDate(0, 0, 1) {
		if c.fullDayEarnings(day) > 0 {
			count++
		}
	}
	return count
}

// monthlyGross 返回指定月份在税后累计预扣计算中使用的应发工资。
func (c *salaryCalculator) monthlyGross(month time.Time) float64 {
	payout := c.projectedPayout(month)
	if payout == nil {
		return 0
	}
	return payout.total
}

// employmentStartMonth 返回指定年度内开始计算个税的月份。
func (c *salaryCalculator) employmentStartMonth(year int) time.Time {
	yearStart := time.Date(year, time.January, 1, 0, 0, 0, 0, planningZone)
	if c.startDate == nil {
		return yearStart
	}
	startMonth := salaryMonthStart(*c.startDate)
	if startMonth.After(yearStart) {
		return startMonth
	}
	return yearStart
}

// socialInsuranceStartMonth 返回指定年度内开始缴纳社保公积金的月份。
func (c *salaryCalculator) socialInsuranceStartMonth(year int) time.Time {
	yearStart := time.Date(year, time.January, 1, 0, 0, 0, 0, planningZone)
	if c.startDate == nil {
		return yearStart
	}
	startMonth := salaryMonthStart(*c.startDate)
	if c.settings.Payroll.SocialInsuranceStartMode == SalaryInsuranceStartNextMonth {
		startMonth = startMonth.AddDate(0, 1, 0)
	}
	if startMonth.After(yearStart) {
		return startMonth
	}
	return yearStart
}

// clampBase 将缴费基数限制在上下限内；0 表示不设置对应边界。
func clampBase(value, minimum, maximum float64) float64 {
	if minimum > 0 && value < minimum {
		value = minimum
	}
	if maximum > 0 && value > maximum {
		value = maximum
	}
	return value
}

// socialContributions 按指定应发工资和月份计算个人社保与公积金，单位为分。
func (c *salaryCalculator) socialContributions(gross float64, month, socialStart time.Time) salaryContribution {
	if month.Before(socialStart) {
		return salaryContribution{}
	}
	payroll := c.settings.Payroll
	grossYuan := gross / 100
	socialBaseInput := grossYuan
	if payroll.SocialBaseMode == SalarySocialBaseCustom {
		socialBaseInput = float64(payroll.SocialBase) / 100
	}
	socialMin, socialMax := float64(payroll.SocialBaseMin)/100, float64(payroll.SocialBaseMax)/100
	housingMin, housingMax := float64(payroll.HousingFundBaseMin)/100, float64(payroll.HousingFundBaseMax)/100
	if payroll.City == SalaryCityShanghai {
		socialMin, socialMax = float64(shanghaiSocialMinMinor)/100, float64(shanghaiSocialMaxMinor)/100
		housingMin, housingMax = float64(shanghaiHousingFundMinMinor)/100, float64(shanghaiHousingFundMaxMinor)/100
	}
	socialBase := clampBase(socialBaseInput, socialMin, socialMax)
	housingBaseInput := socialBaseInput
	if payroll.HousingFundBaseMode == SalaryHousingBaseCustom {
		housingBaseInput = float64(payroll.HousingFundBase) / 100
	}
	housingBase := clampBase(housingBaseInput, housingMin, housingMax)
	socialYuan := socialBase*(payroll.PensionPercent+payroll.MedicalPercent+payroll.UnemploymentPercent)/100 + float64(payroll.MedicalFixedAmount)/100
	housingYuan := housingBase * payroll.HousingFundPercent / 100
	return salaryContribution{
		social:  salaryCentsFromYuan(socialYuan),
		housing: salaryCentsFromYuan(housingYuan),
	}
}

// taxableIncomeCents 返回单月应纳税所得额，单位为分，允许为负数。
func (c *salaryCalculator) taxableIncomeCents(gross, social, housing int64) int64 {
	return gross - social - housing - salaryBasicDeductionMinor - c.settings.Payroll.SpecialDeductions - c.settings.Payroll.OtherDeductions
}

// cumulativeTaxCents 按中国累计预扣税率表计算累计应纳税额，返回未取整的分值。
func cumulativeTaxCents(taxableCents int64) float64 {
	if taxableCents <= 0 {
		return 0
	}
	value := float64(taxableCents)
	switch {
	case taxableCents <= 3_600_000:
		return value * 0.03
	case taxableCents <= 14_400_000:
		return value*0.10 - 252_000
	case taxableCents <= 30_000_000:
		return value*0.20 - 1_692_000
	case taxableCents <= 42_000_000:
		return value*0.25 - 3_192_000
	case taxableCents <= 66_000_000:
		return value*0.30 - 5_292_000
	case taxableCents <= 96_000_000:
		return value*0.35 - 8_592_000
	default:
		return value*0.45 - 18_192_000
	}
}

// taxTotals 从指定月份滚动累计至目标月份之前，计算累计应纳税所得额与已预扣税。
func (c *salaryCalculator) taxTotals(upTo, from, socialStart time.Time) salaryTaxTotals {
	totals := salaryTaxTotals{}
	for month := from; month.Before(upTo); month = month.AddDate(0, 1, 0) {
		gross := c.monthlyGross(month)
		contribution := c.socialContributions(gross, month, socialStart)
		taxable := c.taxableIncomeCents(salaryRoundFloatCents(gross), contribution.social, contribution.housing)
		totals.cumulativeTaxable += taxable
		monthTax := math.Max(0, cumulativeTaxCents(totals.cumulativeTaxable)-totals.cumulativeWithheld)
		totals.cumulativeWithheld += monthTax
	}
	return totals
}

// netBreakdown 计算指定发薪周期的税后拆解，所有金额均以整数分返回。
func (c *salaryCalculator) netBreakdown(payout *salaryPayoutFloat) SalaryPayrollBreakdown {
	if payout == nil {
		return SalaryPayrollBreakdown{}
	}
	year := payout.cycleStart.Year()
	taxYearStart := time.Date(year, time.January, 1, 0, 0, 0, 0, planningZone)
	firstMonth := maxTime(taxYearStart, c.employmentStartMonth(year))
	socialStart := c.socialInsuranceStartMonth(year)
	currentMonth := salaryMonthStart(payout.cycleStart)

	totals := c.taxTotals(currentMonth, firstMonth, socialStart)
	contribution := c.socialContributions(payout.total, currentMonth, socialStart)
	grossCents := salaryRoundFloatCents(payout.total)
	currentTaxable := c.taxableIncomeCents(grossCents, contribution.social, contribution.housing)
	totals.cumulativeTaxable += currentTaxable
	currentTax := math.Max(0, cumulativeTaxCents(totals.cumulativeTaxable)-totals.cumulativeWithheld)
	totals.cumulativeWithheld += currentTax
	incomeTax := int64(math.Round(currentTax))
	netPay := grossCents - contribution.social - contribution.housing - incomeTax
	return SalaryPayrollBreakdown{
		Gross:                   grossCents,
		SocialInsurance:         contribution.social,
		HousingFund:             contribution.housing,
		TaxableIncome:           currentTaxable,
		IncomeTax:               incomeTax,
		NetPay:                  netPay,
		CumulativeTaxableIncome: totals.cumulativeTaxable,
		CumulativeTaxWithheld:   int64(math.Round(totals.cumulativeWithheld)),
	}
}

// netSnapshotFloat 将税前实时快照按当月税后与税前比例映射为税后快照。
func (c *salaryCalculator) netSnapshotFloat(snapshot salarySnapshotFloat, payout *salaryPayoutFloat) salarySnapshotFloat {
	if payout == nil || payout.total <= 0 {
		return salarySnapshotFloat{progress: snapshot.progress, phase: snapshot.phase, minutesRemaining: snapshot.minutesRemaining}
	}
	breakdown := c.netBreakdown(payout)
	earnedRatio := math.Min(1, math.Max(0, snapshot.earned/payout.total))
	dailyRatio := math.Min(1, math.Max(0, snapshot.dailyTotal/payout.total))
	netPay := float64(breakdown.NetPay)
	return salarySnapshotFloat{
		earned:           netPay * earnedRatio,
		dailyTotal:       netPay * dailyRatio,
		progress:         snapshot.progress,
		phase:            snapshot.phase,
		minutesRemaining: snapshot.minutesRemaining,
	}
}

// netAmountForGross 将指定日期的税前收入按该月税后比例换算为税后收入。
func (c *salaryCalculator) netAmountForGross(gross float64, date time.Time) float64 {
	if gross <= 0 {
		return 0
	}
	payout := c.projectedPayout(date)
	if payout == nil || payout.total <= 0 {
		return 0
	}
	breakdown := c.netBreakdown(payout)
	return gross * float64(breakdown.NetPay) / payout.total
}

// netWeekEarnings 返回本周一至当前时刻的税后收入，逐日按当月税后比例换算。
func (c *salaryCalculator) netWeekEarnings(now time.Time) float64 {
	today := salaryDateOnly(now)
	weekday := salaryWeekday(today)
	start := today.AddDate(0, 0, -(weekday - 1))
	total := 0.0
	for day := start; !day.After(today); day = day.AddDate(0, 0, 1) {
		gross := c.fullDayEarnings(day)
		if salarySameDay(day, now) {
			gross = c.snapshot(now).earned
		}
		total += c.netAmountForGross(gross, day)
	}
	return total
}

// netCumulativeEarnings 返回入职以来累计税后收入，已完成月份按整月净额计算。
func (c *salaryCalculator) netCumulativeEarnings(now time.Time) float64 {
	if c.startDate == nil {
		return 0
	}
	today := salaryDateOnly(now)
	if c.startDate.After(today) {
		return 0
	}
	firstMonth := salaryMonthStart(*c.startDate)
	currentMonth := salaryMonthStart(now)
	total := 0.0
	for month := firstMonth; month.Before(currentMonth); month = month.AddDate(0, 1, 0) {
		if payout := c.projectedPayout(month); payout != nil {
			total += float64(c.netBreakdown(payout).NetPay)
		}
	}
	firstDay := maxTime(currentMonth, *c.startDate)
	gross := 0.0
	for day := firstDay; day.Before(today); day = day.AddDate(0, 0, 1) {
		gross += c.fullDayEarnings(day)
	}
	gross += c.snapshot(now).earned
	return total + c.netAmountForGross(gross, now)
}

// liveSchedule 构造前端逐秒刷新今日收入所需的时间区间和费率信息。
func (c *salaryCalculator) liveSchedule(date time.Time, snapshot salarySnapshotFloat) SalaryLiveSchedule {
	effectiveRate := c.shiftRate(date)
	mode := salaryLiveModeRest
	if record := c.record(date); record != nil {
		switch record.Status {
		case SalaryStatusWorkday:
			effectiveRate = c.overtimeDailyRate(date)
			mode = salaryLiveModeLive
		case SalaryStatusPersonalLeavePart:
			mode = salaryLiveModeLive
		}
	} else if effectiveRate > 0 {
		mode = salaryLiveModeLive
	}
	dayWorkMinutes := c.workMinutesOn(date)
	if dayWorkMinutes <= 0 || effectiveRate <= 0 {
		mode = salaryLiveModeRest
	}
	perSecond := 0.0
	if mode == salaryLiveModeLive {
		perSecond = effectiveRate / float64(dayWorkMinutes) / 60
	}
	breaks := make([]SalaryMinuteRange, 0, len(c.settings.Breaks))
	for _, brk := range c.settings.Breaks {
		brkStart, brkEnd := breakMinutes(brk)
		breaks = append(breaks, SalaryMinuteRange{StartMinutes: brkStart, EndMinutes: brkEnd})
	}
	hasPartialLeave := false
	leaveStart, leaveEnd := 0, 0
	if record := c.record(date); record != nil && record.Status == SalaryStatusPersonalLeavePart {
		hasPartialLeave = true
		leaveStart, leaveEnd = record.LeaveStartMinutes, record.LeaveEndMinutes
	}
	return SalaryLiveSchedule{
		Mode:                mode,
		PerSecond:           perSecond,
		WorkStartMinutes:    c.settings.WorkStartMinutes,
		EffectiveEndMinutes: c.effectiveEndMinutes(date),
		WorkMinutes:         dayWorkMinutes,
		Breaks:              breaks,
		HasPartialLeave:     hasPartialLeave,
		LeaveStartMinutes:   leaveStart,
		LeaveEndMinutes:     leaveEnd,
		DailyTotal:          salaryRoundFloatCents(snapshot.dailyTotal),
	}
}

// paydayEntries 将最近两次发薪安排转换为接口响应结构，并按配置填充税后金额。
func (c *salaryCalculator) paydayEntries(now time.Time, payrollEnabled bool) []SalaryPaydayEntry {
	schedule := c.payoutSchedule(now)
	if schedule == nil {
		return []SalaryPaydayEntry{}
	}
	entries := []salaryPaydayFloat{schedule.upcoming, schedule.following}
	result := make([]SalaryPaydayEntry, 0, len(entries))
	for _, entry := range entries {
		item := SalaryPaydayEntry{
			Payday:        salaryDateKey(entry.payday),
			DaysRemaining: entry.daysRemaining,
			Payout:        salaryPayoutFromFloat(entry.payout),
		}
		if entry.payout != nil {
			item.SalaryMonth = salaryMonthStart(entry.payout.cycleStart).Format("2006-01")
			if payrollEnabled {
				netPay := c.netBreakdown(entry.payout).NetPay
				item.NetPay = &netPay
			}
		} else {
			item.SalaryMonth = salaryMonthStart(entry.payday).Format("2006-01")
		}
		result = append(result, item)
	}
	return result
}

// calendarDays 生成指定月份的月历，包含节假日、补班、工作日类型和手工标记。
func (c *salaryCalculator) calendarDays(monthStart, now time.Time) []SalaryCalendarDay {
	next := monthStart.AddDate(0, 1, 0)
	today := salaryDateOnly(now)
	days := make([]SalaryCalendarDay, 0, next.Sub(monthStart)/(24*time.Hour))
	for day := monthStart; day.Before(next); day = day.AddDate(0, 0, 1) {
		key := salaryDateKey(day)
		kind := SalaryDayKindRest
		switch {
		case c.holidays.isAdjustedWorkday(key):
			kind = SalaryDayKindAdjustedWorkday
		case c.holidays.isHoliday(key):
			kind = SalaryDayKindHoliday
		case c.isConfiguredWorkday(day):
			if c.isStandardWorkday(day) {
				kind = SalaryDayKindWorkday
			} else {
				kind = SalaryDayKindOvertime
			}
		}
		item := SalaryCalendarDay{
			Date:        key,
			Day:         day.Day(),
			Weekday:     salaryWeekday(day),
			Kind:        kind,
			HolidayName: c.holidays.name(key),
			IsToday:     salarySameDay(day, today),
		}
		if record := c.record(day); record != nil {
			item.Record = record
		}
		days = append(days, item)
	}
	return days
}

// summary 汇总今日、本周、本月、累计收入和最近两次发薪信息。
func (c *salaryCalculator) summary(now time.Time) SalarySummary {
	now = now.In(planningZone)
	today := salaryDateOnly(now)
	snapshot := c.snapshot(now)
	todaySnapshot := salarySnapshotFromFloat(snapshot)
	payout := c.projectedPayout(today)
	payrollEnabled := c.settings.Payroll.IsEnabled

	todayNet := todaySnapshot
	netRatio := 1.0
	var breakdown *SalaryPayrollBreakdown
	if payrollEnabled {
		netRatio = 0
		if payout != nil {
			computed := c.netBreakdown(payout)
			breakdown = &computed
			if payout.total > 0 {
				netRatio = float64(computed.NetPay) / payout.total
			}
			todayNet = salarySnapshotFromFloat(c.netSnapshotFloat(snapshot, payout))
		} else {
			todayNet = SalarySnapshot{Progress: todaySnapshot.Progress, Phase: todaySnapshot.Phase, MinutesRemaining: todaySnapshot.MinutesRemaining}
		}
	}

	weekGrossFloat := c.weekEarnings(now)
	monthGrossFloat := c.monthEarnings(now)
	cumulativeGrossFloat := c.cumulativeEarnings(now)
	weekGross := salaryRoundFloatCents(weekGrossFloat)
	monthGross := salaryRoundFloatCents(monthGrossFloat)
	cumulativeGross := salaryRoundFloatCents(cumulativeGrossFloat)
	weekNet, monthNet, cumulativeNet := weekGross, monthGross, cumulativeGross
	if payrollEnabled {
		weekNet = salaryRoundFloatCents(c.netWeekEarnings(now))
		monthNet = salaryRoundFloatCents(c.netAmountForGross(monthGrossFloat, today))
		cumulativeNet = salaryRoundFloatCents(c.netCumulativeEarnings(now))
	}
	paidDays := c.paidDaysInMonth(now)
	averageDailyGross, averageDailyNet := int64(0), int64(0)
	if paidDays > 0 {
		averageDailyGross = salaryRoundFloatCents(monthGrossFloat / float64(paidDays))
		if payrollEnabled {
			averageDailyNet = salaryRoundFloatCents(c.netAmountForGross(monthGrossFloat, today) / float64(paidDays))
		} else {
			averageDailyNet = averageDailyGross
		}
	}
	return SalarySummary{
		Date:               salaryDateKey(today),
		Today:              todaySnapshot,
		TodayNet:           todayNet,
		Live:               c.liveSchedule(today, snapshot),
		NetRatio:           netRatio,
		WeekGross:          weekGross,
		WeekNet:            weekNet,
		MonthGross:         monthGross,
		MonthNet:           monthNet,
		CumulativeGross:    cumulativeGross,
		CumulativeNet:      cumulativeNet,
		DaysSinceStart:     c.daysSinceStart(now),
		PaidDaysInMonth:    paidDays,
		AverageDailyGross:  averageDailyGross,
		AverageDailyNet:    averageDailyNet,
		BaseDailyGross:     salaryRoundFloatCents(c.baseDailyRate(today)),
		OvertimeDailyGross: salaryRoundFloatCents(c.overtimeDailyRate(today)),
		Payout:             salaryPayoutFromFloat(payout),
		Payroll:            breakdown,
		Paydays:            c.paydayEntries(now, payrollEnabled),
	}
}

// maxInt 返回两个整数中的较大值。
func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

// minInt 返回两个整数中的较小值。
func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

// maxTime 返回两个时间中的较晚值。
func maxTime(a, b time.Time) time.Time {
	if a.After(b) {
		return a
	}
	return b
}
