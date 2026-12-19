import type { IncomeSettings, Cashflow } from "./income";
// 薪资日历数据模型与计算工具：处理上海时区、实时计薪快照、月历网格和配置转换。

export type SalaryDayStatus = "workday" | "off" | "annual_leave" | "personal_leave_full" | "personal_leave_part";
export type SalaryDayKind = "workday" | "overtime" | "adjusted_workday" | "holiday" | "rest";
export type SalaryPhase = "before_work" | "working" | "lunch_break" | "after_work" | "rest_day";
export type SalaryCity = "custom" | "shanghai";
export type SalarySocialBaseMode = "monthly_gross" | "custom";
export type SalaryHousingFundBaseMode = "same_as_social_base" | "custom";
export type SalaryInsuranceStartMode = "hire_month" | "next_month";

// SalaryBreak 描述一个不计薪的休息时间段，分钟数从当天零点起算。
export type SalaryBreak = { name: string; start_minutes: number; end_minutes: number };
// SalaryEarlyOffWeekday 描述每周固定提前下班的规则，1=周一 到 7=周日。
export type SalaryEarlyOffWeekday = { weekday: number; end_minutes: number };
// SalaryEarlyOffDate 描述指定日期提前下班的规则，优先于每周规则。
export type SalaryEarlyOffDate = { date: string; end_minutes: number };

// SalaryPayroll 描述税后估算配置，响应金额及基数均为最小货币单位。
export type SalaryPayroll = {
  is_enabled: boolean;
  display_net: boolean;
  city: SalaryCity;
  social_base_mode: SalarySocialBaseMode;
  social_base: number;
  social_base_min: number;
  social_base_max: number;
  housing_fund_base_mode: SalaryHousingFundBaseMode;
  housing_fund_base: number;
  housing_fund_base_min: number;
  housing_fund_base_max: number;
  pension_percent: number;
  medical_percent: number;
  medical_fixed_amount: number;
  unemployment_percent: number;
  housing_fund_percent: number;
  special_deductions: number;
  other_deductions: number;
  social_insurance_start_mode: SalaryInsuranceStartMode;
};

// SalarySettingsData 描述持久化的计薪配置，响应金额均为最小货币单位。
export type SalarySettingsData = {
  monthly_salary: number;
  work_start_minutes: number;
  work_end_minutes: number;
  breaks: SalaryBreak[];
  workdays: number[];
  overtime_multiplier: number;
  early_off_weekdays: SalaryEarlyOffWeekday[];
  early_off_dates: SalaryEarlyOffDate[];
  payday: number;
  start_date: string | null;
  payroll: SalaryPayroll;
};

// SalarySettings 在计薪配置之外附带乐观锁版本与更新时间。
export type SalarySettings = SalarySettingsData & { income_version: number; income_salary?: number; bonus_start?: string; version: number; updated_at?: string };

// SalaryPayrollInput 描述写入请求中的税后配置，金额使用主货币单位。
export type SalaryPayrollInput = {
  isEnabled: boolean;
  displayNet: boolean;
  city: SalaryCity;
  socialBaseMode: SalarySocialBaseMode;
  socialBase: number;
  socialBaseMin: number;
  socialBaseMax: number;
  housingFundBaseMode: SalaryHousingFundBaseMode;
  housingFundBase: number;
  housingFundBaseMin: number;
  housingFundBaseMax: number;
  pensionPercent: number;
  medicalPercent: number;
  medicalFixedAmount: number;
  unemploymentPercent: number;
  housingFundPercent: number;
  specialDeductions: number;
  otherDeductions: number;
  socialInsuranceStartMode: SalaryInsuranceStartMode;
};

// SalarySettingsInput 描述保存完整计薪配置的请求，金额使用主货币单位。
export type SalarySettingsInput = {
  version: number;
  monthlySalary: number;
  workStartMinutes: number;
  workEndMinutes: number;
  breaks: Array<{ name: string; startMinutes: number; endMinutes: number }>;
  workdays: number[];
  overtimeMultiplier: number;
  earlyOffWeekdays: Array<{ weekday: number; endMinutes: number }>;
  earlyOffDates: Array<{ date: string; endMinutes: number }>;
  payday: number;
  startDate: string;
  payroll: SalaryPayrollInput;
};

// SalaryDayRecord 表示某天的手工出勤标记及其乐观锁版本。
export type SalaryDayRecord = {
  date: string;
  status: SalaryDayStatus;
  leave_start_minutes: number;
  leave_end_minutes: number;
  version: number;
};

// SalaryCalendarDay 描述月历中的一天及节假日、出勤标记等派生信息。
export type SalaryCalendarDay = {
  date: string;
  day: number;
  weekday: number;
  kind: SalaryDayKind;
  holiday_name?: string;
  is_today: boolean;
  record: SalaryDayRecord | null;
};

// SalaryMinuteRange 描述一段以分钟计的日内时间范围。
export type SalaryMinuteRange = { start_minutes: number; end_minutes: number };

// SalarySnapshot 描述某一时刻的当日收入进度和所处阶段，金额单位为分。
export type SalarySnapshot = {
  earned: number;
  daily_total: number;
  progress: number;
  phase: SalaryPhase;
  minutes_remaining: number;
};

// SalaryLiveSchedule 提供前端逐秒刷新今日收入所需的时间段和费率信息。
export type SalaryLiveSchedule = {
  mode: "live" | "rest";
  per_second: number;
  work_start_minutes: number;
  effective_end_minutes: number;
  work_minutes: number;
  breaks: SalaryMinuteRange[];
  has_partial_leave: boolean;
  leave_start_minutes: number;
  leave_end_minutes: number;
  daily_total: number;
};

// SalaryPayout 描述一个发薪周期内应发工资的构成，金额单位为分。
export type SalaryPayout = {
  base: number;
  overtime: number;
  leave_deduction: number;
  total: number;
  cycle_start: string;
  cycle_end: string;
};

// SalaryPayrollBreakdown 描述一个发薪周期的税后拆解，金额单位为分。
export type SalaryPayrollBreakdown = {
  gross: number;
  social_insurance: number;
  housing_fund: number;
  taxable_income: number;
  income_tax: number;
  net_pay: number;
  cumulative_taxable_income: number;
  cumulative_tax_withheld: number;
};

// SalaryPaydayEntry 描述一次即将发生的发薪安排及其对应工资月份。
export type SalaryPaydayEntry = {
  payday: string;
  days_remaining: number;
  salary_month: string;
  payout: SalaryPayout | null;
  net_pay: number | null;
};

// SalarySummary 描述薪资页面所需的今日、本周、本月、累计和发薪汇总。
export type SalarySummary = {
  date: string;
  today: SalarySnapshot;
  today_net: SalarySnapshot;
  live: SalaryLiveSchedule;
  net_ratio: number;
  week_gross: number;
  week_net: number;
  month_gross: number;
  month_net: number;
  cumulative_gross: number;
  cumulative_net: number;
  days_since_start: number;
  paid_days_in_month: number;
  average_daily_gross: number;
  average_daily_net: number;
  base_daily_gross: number;
  overtime_daily_gross: number;
  payout: SalaryPayout | null;
  payroll: SalaryPayrollBreakdown | null;
  paydays: SalaryPaydayEntry[];
};

// SalaryCalendar 汇总薪资页面一次读取所需的配置、月历和实时收入汇总。
export type SalaryCalendar = {
  lifetime: LifetimeItem[];
  slips:PaySlip[];
  receipts:Record<string,Receipt>;
  income: IncomeSettings;
  events: Cashflow[];
  month_payout: SalaryPayout | null;
  month: string;
  settings: SalarySettings;
  days: SalaryCalendarDay[];
  summary: SalarySummary;
  moneyUnit?: "minor";
};

// SalaryClock 描述上海时区下的日期、分钟数和秒数。
export type SalaryClock = { date: string; month: string; minutesOfDay: number; secondsOfDay: number };

// SalaryDisplaySnapshot 描述页面实时展示所需的收入快照与暂停原因。
export type SalaryDisplaySnapshot = {
  earned: number;
  dailyTotal: number;
  progress: number;
  phase: SalaryPhase;
  minutesRemaining: number;
  pauseReason: "break" | "leave" | null;
};

// SalaryDayMark 描述月历单元格中的短标签和样式分类。
export type SalaryDayMark = { label: string; tone: string };

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const moneyFormatters = new Map<number, Intl.NumberFormat>();

// padTwo 将整数补齐为两位字符串。
function padTwo(value: number) {
  return String(value).padStart(2, "0");
}

// shanghaiClock 按后端固定的东八区口径返回指定时刻的上海日期与日内时间。
export function shanghaiClock(date: Date): SalaryClock {
  const shifted = new Date(date.getTime() + SHANGHAI_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const hours = shifted.getUTCHours();
  const minutes = shifted.getUTCMinutes();
  const seconds = shifted.getUTCSeconds();
  return {
    date: `${year}-${padTwo(month)}-${padTwo(day)}`,
    month: `${year}-${padTwo(month)}`,
    minutesOfDay: hours * 60 + minutes,
    secondsOfDay: hours * 3600 + minutes * 60 + seconds,
  };
}

// shanghaiDateKey 返回指定时刻在上海时区的日期字符串。
export function shanghaiDateKey(date: Date) {
  return shanghaiClock(date).date;
}

// shanghaiMonthKey 返回指定时刻在上海时区的月份字符串。
export function shanghaiMonthKey(date: Date) {
  return shanghaiClock(date).month;
}

// shiftSalaryMonth 将 YYYY-MM 月份按自然月前后移动。
export function shiftSalaryMonth(month: string, delta: number) {
  const [year, value] = month.split("-").map(Number);
  if (!Number.isInteger(year) || !Number.isInteger(value)) return month;
  const shifted = new Date(Date.UTC(year, value - 1 + delta, 1));
  return `${shifted.getUTCFullYear()}-${padTwo(shifted.getUTCMonth() + 1)}`;
}

// salaryMonthTitle 将 YYYY-MM 格式化为中文年月标题。
export function salaryMonthTitle(month: string) {
  const [year, value] = month.split("-").map(Number);
  return `${year}年${value}月`;
}

// salaryDateTitle 将 YYYY-MM-DD 格式化为中文月日。
export function salaryDateTitle(date: string) {
  const [, month, day] = date.split("-").map(Number);
  return `${month}月${day}日`;
}

// salaryWeekdayName 返回 1=周一 到 7=周日 对应的中文星期名称。
export function salaryWeekdayName(weekday: number) {
  return ["周一", "周二", "周三", "周四", "周五", "周六", "周日"][weekday - 1] ?? "";
}

// salaryTimeValue 将分钟数转换为 input[type=time] 可识别的 HH:MM 字符串。
export function salaryTimeValue(minutes: number) {
  const safe = Math.max(0, Math.min(23 * 60 + 59, Math.round(minutes || 0)));
  return `${padTwo(Math.floor(safe / 60))}:${padTwo(safe % 60)}`;
}

// parseSalaryTime 将 HH:MM 时间字符串解析为当天零点起的分钟数，无效时返回 null。
export function parseSalaryTime(value: string) {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

// formatSalaryDuration 将分钟数格式化为小时和分钟组合文本。
export function formatSalaryDuration(minutes: number) {
  const safe = Math.max(0, Math.round(minutes));
  const hours = Math.floor(safe / 60);
  const rest = safe % 60;
  if (hours === 0) return `${rest} 分钟`;
  return rest === 0 ? `${hours} 小时` : `${hours} 小时 ${rest} 分钟`;
}

// formatSalaryMoney 将以分为单位的金额格式化为人民币文本。
export function formatSalaryMoney(cents: number, digits = 2) {
  const safeDigits = Math.max(0, Math.min(2, digits));
  let formatter = moneyFormatters.get(safeDigits);
  if (!formatter) {
    formatter = new Intl.NumberFormat("zh-CN", {
      style: "currency",
      currency: "CNY",
      minimumFractionDigits: safeDigits,
      maximumFractionDigits: safeDigits,
    });
    moneyFormatters.set(safeDigits, formatter);
  }
  return formatter.format(Number.isFinite(cents) ? cents / 100 : 0);
}

// salaryCalendarCells 生成周一开头并补齐整周的月历单元格。
export function salaryCalendarCells(days: SalaryCalendarDay[]) {
  const leading = days.length ? Math.max(0, (days[0].weekday - 1) % 7) : 0;
  const cells: Array<SalaryCalendarDay | null> = [...Array.from({ length: leading }, () => null), ...days];
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

// salaryDayMark 返回月历单元格显示的短标签与颜色分类。
export function salaryDayMark(day: SalaryCalendarDay): SalaryDayMark {
  if (day.record) {
    switch (day.record.status) {
      case "workday": return { label: "加班", tone: "overtime" };
      case "off": return { label: "休", tone: "off" };
      case "annual_leave": return { label: "年假", tone: "annual" };
      case "personal_leave_full":
      case "personal_leave_part": return { label: "事假", tone: "leave" };
    }
  }
  if (day.kind === "adjusted_workday") return { label: "补班", tone: "adjusted" };
  if (day.kind === "holiday") {
    const name = day.holiday_name ?? "";
    return { label: Array.from(name).length <= 2 ? name || "节" : "节", tone: "holiday" };
  }
  if (day.kind === "overtime") return { label: "加班", tone: "overtime" };
  if (day.kind === "workday") return { label: "班", tone: "workday" };
  return { label: "休", tone: "rest" };
}

// salaryWorkedSeconds 计算截至指定秒数已计薪的秒数，扣除休息和时段事假。
export function salaryWorkedSeconds(secondsOfDay: number, live: SalaryLiveSchedule) {
  const start = live.work_start_minutes * 60;
  const end = live.effective_end_minutes * 60;
  if (secondsOfDay <= start || end <= start) return 0;
  const capped = Math.min(secondsOfDay, end);
  let worked = capped - start;
  for (const item of live.breaks) {
    const itemStart = item.start_minutes * 60;
    const itemEnd = item.end_minutes * 60;
    worked -= Math.max(0, Math.min(capped, itemEnd) - Math.max(start, itemStart));
  }
  if (live.has_partial_leave) {
    const leaveStart = live.leave_start_minutes * 60;
    const leaveEnd = live.leave_end_minutes * 60;
    worked -= Math.max(0, Math.min(capped, leaveEnd) - Math.max(start, leaveStart));
  }
  return Math.max(0, worked);
}

// salaryLivePhase 根据当前秒数计算工作阶段、剩余分钟和暂停原因。
export function salaryLivePhase(secondsOfDay: number, live: SalaryLiveSchedule) {
  const minute = Math.floor(secondsOfDay / 60);
  const minutesRemaining = Math.max(0, live.effective_end_minutes - minute);
  if (minute < live.work_start_minutes) return { phase: "before_work" as SalaryPhase, minutesRemaining, pauseReason: null };
  if (minute >= live.effective_end_minutes) return { phase: "after_work" as SalaryPhase, minutesRemaining: 0, pauseReason: null };
  const breakItem = live.breaks.find(item => item.end_minutes <= live.effective_end_minutes && minute >= item.start_minutes && minute < item.end_minutes);
  if (breakItem) return { phase: "lunch_break" as SalaryPhase, minutesRemaining, pauseReason: "break" as const };
  if (live.has_partial_leave && minute >= live.leave_start_minutes && minute < live.leave_end_minutes) {
    return { phase: "lunch_break" as SalaryPhase, minutesRemaining, pauseReason: "leave" as const };
  }
  return { phase: "working" as SalaryPhase, minutesRemaining, pauseReason: null };
}

// liveSalarySnapshot 生成每秒刷新使用的收入快照，休息日沿用后端静态结果。
export function liveSalarySnapshot(summary: SalarySummary, secondsOfDay: number, useNet: boolean, sameDay = true): SalaryDisplaySnapshot {
  const source = useNet ? summary.today_net : summary.today;
  if (!sameDay || summary.live.mode !== "live") {
    return {
      earned: source.earned,
      dailyTotal: source.daily_total,
      progress: source.progress,
      phase: source.phase,
      minutesRemaining: source.minutes_remaining,
      pauseReason: source.phase === "lunch_break" ? "break" : null,
    };
  }
  const workedSeconds = salaryWorkedSeconds(secondsOfDay, summary.live);
  const totalSeconds = summary.live.work_minutes * 60;
  const ratio = useNet ? summary.net_ratio : 1;
  const { phase, minutesRemaining, pauseReason } = salaryLivePhase(secondsOfDay, summary.live);
  return {
    earned: summary.live.per_second * workedSeconds * ratio,
    dailyTotal: summary.live.daily_total * ratio,
    progress: totalSeconds > 0 ? Math.min(1, Math.max(0, workedSeconds / totalSeconds)) : 0,
    phase,
    minutesRemaining,
    pauseReason,
  };
}

// salaryPhaseLabel 返回工作阶段的中文标签。
export function salaryPhaseLabel(phase: SalaryPhase) {
  switch (phase) {
    case "before_work": return "尚未上班";
    case "working": return "计薪中";
    case "lunch_break": return "休息中";
    case "after_work": return "今日已收工";
    case "rest_day": return "休息日";
  }
}

// salaryPaydayCountdown 返回发薪倒计时的中文说明。
export function salaryPaydayCountdown(daysRemaining: number) {
  if (daysRemaining <= 0) return "今天发薪";
  return `${daysRemaining} 天后发薪`;
}

// salarySettingsToInput 将响应配置转换为完整保存请求，金额由分换算为元。
export function salarySettingsToInput(settings: SalarySettings): SalarySettingsInput {
  return {
    version: settings.version,
    monthlySalary: settings.monthly_salary / 100,
    workStartMinutes: settings.work_start_minutes,
    workEndMinutes: settings.work_end_minutes,
    breaks: settings.breaks.map(/* 将休息时段字段转换为写入请求格式。 */ item => ({
      name: item.name,
      startMinutes: item.start_minutes,
      endMinutes: item.end_minutes,
    })),
    workdays: [...settings.workdays],
    overtimeMultiplier: settings.overtime_multiplier,
    earlyOffWeekdays: settings.early_off_weekdays.map(/* 将每周早下班规则转换为写入请求格式。 */ item => ({
      weekday: item.weekday,
      endMinutes: item.end_minutes,
    })),
    earlyOffDates: settings.early_off_dates.map(/* 将指定日期早下班规则转换为写入请求格式。 */ item => ({
      date: item.date,
      endMinutes: item.end_minutes,
    })),
    payday: settings.payday,
    startDate: settings.start_date ?? "",
    payroll: {
      isEnabled: settings.payroll.is_enabled,
      displayNet: settings.payroll.display_net,
      city: settings.payroll.city,
      socialBaseMode: settings.payroll.social_base_mode,
      socialBase: settings.payroll.social_base / 100,
      socialBaseMin: settings.payroll.social_base_min / 100,
      socialBaseMax: settings.payroll.social_base_max / 100,
      housingFundBaseMode: settings.payroll.housing_fund_base_mode,
      housingFundBase: settings.payroll.housing_fund_base / 100,
      housingFundBaseMin: settings.payroll.housing_fund_base_min / 100,
      housingFundBaseMax: settings.payroll.housing_fund_base_max / 100,
      pensionPercent: settings.payroll.pension_percent,
      medicalPercent: settings.payroll.medical_percent,
      medicalFixedAmount: settings.payroll.medical_fixed_amount / 100,
      unemploymentPercent: settings.payroll.unemployment_percent,
      housingFundPercent: settings.payroll.housing_fund_percent,
      specialDeductions: settings.payroll.special_deductions / 100,
      otherDeductions: settings.payroll.other_deductions / 100,
      socialInsuranceStartMode: settings.payroll.social_insurance_start_mode,
    },
  };
}

// PaySlip 按工资所属月或额外收入发放月展示，已到账时使用保存的快照。
export type PaySlip=Cashflow & {key:string;month:string;name:string;kind:string;payout?:SalaryPayout;payroll?:SalaryPayrollBreakdown};
// Receipt 保存实际到账日期、金额及资产关联方式。
export type Receipt={revision:number; unpaid?:boolean; asset_id?:number; cny?:number;slip:PaySlip;received:string;actual:number;target?:string;credit:boolean};

// LifetimeItem 按原币和人民币记录每一笔实际或预计收入，汇率缺失时保留空值。
export type LifetimeItem = {
  key:string; name:string; kind:"salary"|"bonus"|"option"; date:string;
  status:"paid"|"pending"|"current"; amount:number; currency:string; cny:number|null; gross?:boolean;
};
