// 薪资日历内置节假日表：包含 2025 至 2027 年法定节假日与调休补班安排。

package service

// salaryHolidayDay 描述一条节假日或调休补班记录。
type salaryHolidayDay struct {
	Date     string // 日期，格式为 YYYY-MM-DD。
	Name     string // 节日名称。
	IsOffDay bool   // 是否放假；false 表示调休补班。
}

// salaryHolidayTable 保存按日期索引的法定节假日与调休补班信息。
type salaryHolidayTable struct {
	holidays map[string]string // 法定节假日日期到节日名称的映射。
	adjusted map[string]string // 调休补班日期到节日名称的映射。
}

// salaryHolidayDays 为国务院公布的节假日安排，数据来自 NateScarlet/holiday-cn。
var salaryHolidayDays = []salaryHolidayDay{
	{Date: "2025-01-01", Name: "元旦", IsOffDay: true},
	{Date: "2025-01-26", Name: "春节", IsOffDay: false},
	{Date: "2025-01-28", Name: "春节", IsOffDay: true},
	{Date: "2025-01-29", Name: "春节", IsOffDay: true},
	{Date: "2025-01-30", Name: "春节", IsOffDay: true},
	{Date: "2025-01-31", Name: "春节", IsOffDay: true},
	{Date: "2025-02-01", Name: "春节", IsOffDay: true},
	{Date: "2025-02-02", Name: "春节", IsOffDay: true},
	{Date: "2025-02-03", Name: "春节", IsOffDay: true},
	{Date: "2025-02-04", Name: "春节", IsOffDay: true},
	{Date: "2025-02-08", Name: "春节", IsOffDay: false},
	{Date: "2025-04-04", Name: "清明节", IsOffDay: true},
	{Date: "2025-04-05", Name: "清明节", IsOffDay: true},
	{Date: "2025-04-06", Name: "清明节", IsOffDay: true},
	{Date: "2025-04-27", Name: "劳动节", IsOffDay: false},
	{Date: "2025-05-01", Name: "劳动节", IsOffDay: true},
	{Date: "2025-05-02", Name: "劳动节", IsOffDay: true},
	{Date: "2025-05-03", Name: "劳动节", IsOffDay: true},
	{Date: "2025-05-04", Name: "劳动节", IsOffDay: true},
	{Date: "2025-05-05", Name: "劳动节", IsOffDay: true},
	{Date: "2025-05-31", Name: "端午节", IsOffDay: true},
	{Date: "2025-06-01", Name: "端午节", IsOffDay: true},
	{Date: "2025-06-02", Name: "端午节", IsOffDay: true},
	{Date: "2025-09-28", Name: "国庆节、中秋节", IsOffDay: false},
	{Date: "2025-10-01", Name: "国庆节、中秋节", IsOffDay: true},
	{Date: "2025-10-02", Name: "国庆节、中秋节", IsOffDay: true},
	{Date: "2025-10-03", Name: "国庆节、中秋节", IsOffDay: true},
	{Date: "2025-10-04", Name: "国庆节、中秋节", IsOffDay: true},
	{Date: "2025-10-05", Name: "国庆节、中秋节", IsOffDay: true},
	{Date: "2025-10-06", Name: "国庆节、中秋节", IsOffDay: true},
	{Date: "2025-10-07", Name: "国庆节、中秋节", IsOffDay: true},
	{Date: "2025-10-08", Name: "国庆节、中秋节", IsOffDay: true},
	{Date: "2025-10-11", Name: "国庆节、中秋节", IsOffDay: false},
	{Date: "2026-01-01", Name: "元旦", IsOffDay: true},
	{Date: "2026-01-02", Name: "元旦", IsOffDay: true},
	{Date: "2026-01-03", Name: "元旦", IsOffDay: true},
	{Date: "2026-01-04", Name: "元旦", IsOffDay: false},
	{Date: "2026-02-14", Name: "春节", IsOffDay: false},
	{Date: "2026-02-15", Name: "春节", IsOffDay: true},
	{Date: "2026-02-16", Name: "春节", IsOffDay: true},
	{Date: "2026-02-17", Name: "春节", IsOffDay: true},
	{Date: "2026-02-18", Name: "春节", IsOffDay: true},
	{Date: "2026-02-19", Name: "春节", IsOffDay: true},
	{Date: "2026-02-20", Name: "春节", IsOffDay: true},
	{Date: "2026-02-21", Name: "春节", IsOffDay: true},
	{Date: "2026-02-22", Name: "春节", IsOffDay: true},
	{Date: "2026-02-23", Name: "春节", IsOffDay: true},
	{Date: "2026-02-28", Name: "春节", IsOffDay: false},
	{Date: "2026-04-04", Name: "清明节", IsOffDay: true},
	{Date: "2026-04-05", Name: "清明节", IsOffDay: true},
	{Date: "2026-04-06", Name: "清明节", IsOffDay: true},
	{Date: "2026-05-01", Name: "劳动节", IsOffDay: true},
	{Date: "2026-05-02", Name: "劳动节", IsOffDay: true},
	{Date: "2026-05-03", Name: "劳动节", IsOffDay: true},
	{Date: "2026-05-04", Name: "劳动节", IsOffDay: true},
	{Date: "2026-05-05", Name: "劳动节", IsOffDay: true},
	{Date: "2026-05-09", Name: "劳动节", IsOffDay: false},
	{Date: "2026-06-19", Name: "端午节", IsOffDay: true},
	{Date: "2026-06-20", Name: "端午节", IsOffDay: true},
	{Date: "2026-06-21", Name: "端午节", IsOffDay: true},
	{Date: "2026-09-20", Name: "国庆节", IsOffDay: false},
	{Date: "2026-09-25", Name: "中秋节", IsOffDay: true},
	{Date: "2026-09-26", Name: "中秋节", IsOffDay: true},
	{Date: "2026-09-27", Name: "中秋节", IsOffDay: true},
	{Date: "2026-10-01", Name: "国庆节", IsOffDay: true},
	{Date: "2026-10-02", Name: "国庆节", IsOffDay: true},
	{Date: "2026-10-03", Name: "国庆节", IsOffDay: true},
	{Date: "2026-10-04", Name: "国庆节", IsOffDay: true},
	{Date: "2026-10-05", Name: "国庆节", IsOffDay: true},
	{Date: "2026-10-06", Name: "国庆节", IsOffDay: true},
	{Date: "2026-10-07", Name: "国庆节", IsOffDay: true},
	{Date: "2026-10-10", Name: "国庆节", IsOffDay: false},
	{Date: "2027-01-01", Name: "元旦", IsOffDay: true},
	{Date: "2027-01-02", Name: "元旦", IsOffDay: true},
	{Date: "2027-01-03", Name: "元旦", IsOffDay: true},
	{Date: "2027-01-31", Name: "春节", IsOffDay: false},
	{Date: "2027-02-05", Name: "春节", IsOffDay: true},
	{Date: "2027-02-06", Name: "春节", IsOffDay: true},
	{Date: "2027-02-07", Name: "春节", IsOffDay: true},
	{Date: "2027-02-08", Name: "春节", IsOffDay: true},
	{Date: "2027-02-09", Name: "春节", IsOffDay: true},
	{Date: "2027-02-10", Name: "春节", IsOffDay: true},
	{Date: "2027-02-11", Name: "春节", IsOffDay: true},
	{Date: "2027-02-12", Name: "春节", IsOffDay: true},
	{Date: "2027-02-13", Name: "春节", IsOffDay: true},
	{Date: "2027-02-14", Name: "春节", IsOffDay: false},
	{Date: "2027-04-03", Name: "清明节", IsOffDay: true},
	{Date: "2027-04-04", Name: "清明节", IsOffDay: true},
	{Date: "2027-04-05", Name: "清明节", IsOffDay: true},
	{Date: "2027-05-01", Name: "劳动节", IsOffDay: true},
	{Date: "2027-05-02", Name: "劳动节", IsOffDay: true},
	{Date: "2027-05-03", Name: "劳动节", IsOffDay: true},
	{Date: "2027-05-04", Name: "劳动节", IsOffDay: true},
	{Date: "2027-05-05", Name: "劳动节", IsOffDay: true},
	{Date: "2027-05-08", Name: "劳动节", IsOffDay: false},
	{Date: "2027-06-09", Name: "端午节", IsOffDay: true},
	{Date: "2027-09-15", Name: "中秋节", IsOffDay: true},
	{Date: "2027-09-26", Name: "国庆节", IsOffDay: false},
	{Date: "2027-10-01", Name: "国庆节", IsOffDay: true},
	{Date: "2027-10-02", Name: "国庆节", IsOffDay: true},
	{Date: "2027-10-03", Name: "国庆节", IsOffDay: true},
	{Date: "2027-10-04", Name: "国庆节", IsOffDay: true},
	{Date: "2027-10-05", Name: "国庆节", IsOffDay: true},
	{Date: "2027-10-06", Name: "国庆节", IsOffDay: true},
	{Date: "2027-10-07", Name: "国庆节", IsOffDay: true},
	{Date: "2027-10-09", Name: "国庆节", IsOffDay: false},
}

// newSalaryHolidayTable 根据内置日期列表构建可快速查询的节假日与补班索引。
func newSalaryHolidayTable() salaryHolidayTable {
	table := salaryHolidayTable{holidays: make(map[string]string), adjusted: make(map[string]string)}
	for _, day := range salaryHolidayDays {
		if day.IsOffDay {
			table.holidays[day.Date] = day.Name
		} else {
			table.adjusted[day.Date] = day.Name
		}
	}
	return table
}

// defaultSalaryHolidayTable 是全局共享的只读节假日表。
var defaultSalaryHolidayTable = newSalaryHolidayTable()

// isHoliday 判断指定日期是否为法定节假日。
func (h salaryHolidayTable) isHoliday(date string) bool {
	_, ok := h.holidays[date]
	return ok
}

// isAdjustedWorkday 判断指定日期是否为国务院调休补班日。
func (h salaryHolidayTable) isAdjustedWorkday(date string) bool {
	_, ok := h.adjusted[date]
	return ok
}

// name 返回指定日期的节假日或补班名称，不存在时返回空字符串。
func (h salaryHolidayTable) name(date string) string {
	if name, ok := h.holidays[date]; ok {
		return name
	}
	return h.adjusted[date]
}
