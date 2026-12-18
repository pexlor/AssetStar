// 薪资工具测试：验证上海时区、实时计薪进度、月历网格与配置转换。

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatSalaryDuration,
  formatSalaryMoney,
  liveSalarySnapshot,
  parseSalaryTime,
  salaryCalendarCells,
  salaryDayMark,
  salarySettingsToInput,
  salaryTimeValue,
  salaryWorkedSeconds,
  shanghaiClock,
  shiftSalaryMonth,
} from '../src/salary.ts';

const liveSchedule = {
  mode: 'live',
  per_second: 2,
  work_start_minutes: 9 * 60,
  effective_end_minutes: 18 * 60 + 30,
  work_minutes: 480,
  breaks: [{ start_minutes: 12 * 60, end_minutes: 13 * 60 }, { start_minutes: 18 * 60, end_minutes: 18 * 60 + 30 }],
  has_partial_leave: false,
  leave_start_minutes: 0,
  leave_end_minutes: 0,
  daily_total: 57600,
};

const summary = {
  date: '2026-12-18',
  today: { earned: 7200, daily_total: 57600, progress: 0.125, phase: 'working', minutes_remaining: 510 },
  today_net: { earned: 5760, daily_total: 46080, progress: 0.125, phase: 'working', minutes_remaining: 510 },
  live: liveSchedule,
  net_ratio: 0.8,
};

test('Shanghai clock matches the fixed UTC+8 backend timezone', /* 验证后端固定东八区口径与跨日换算。 */ () => {
  const morning = shanghaiClock(new Date('2026-12-18T01:30:45Z'));
  assert.equal(morning.date, '2026-12-18');
  assert.equal(morning.month, '2026-12');
  assert.equal(morning.minutesOfDay, 9 * 60 + 30);
  assert.equal(morning.secondsOfDay, 9 * 3600 + 30 * 60 + 45);

  const nextDay = shanghaiClock(new Date('2026-12-18T16:05:09Z'));
  assert.equal(nextDay.date, '2026-12-19');
  assert.equal(nextDay.month, '2026-12');
  assert.equal(nextDay.secondsOfDay, 5 * 60 + 9);
});

test('month navigation crosses year boundaries', /* 验证月份前后切换不会在跨年时出错。 */ () => {
  assert.equal(shiftSalaryMonth('2026-12', 1), '2027-01');
  assert.equal(shiftSalaryMonth('2026-01', -1), '2025-12');
  assert.equal(shiftSalaryMonth('2026-06', 0), '2026-06');
});

test('time helpers round-trip valid times and format durations', /* 验证时间输入转换与时长格式化。 */ () => {
  assert.equal(salaryTimeValue(9 * 60 + 5), '09:05');
  assert.equal(parseSalaryTime('18:30'), 18 * 60 + 30);
  assert.equal(parseSalaryTime('24:00'), null);
  assert.equal(parseSalaryTime('bad'), null);
  assert.equal(formatSalaryDuration(90), '1 小时 30 分钟');
  assert.equal(formatSalaryDuration(120), '2 小时');
});

test('worked seconds deduct configured breaks and partial personal leave', /* 验证休息时段和时段事假只扣除重叠部分。 */ () => {
  const live = {
    ...liveSchedule,
    has_partial_leave: true,
    leave_start_minutes: 14 * 60,
    leave_end_minutes: 16 * 60,
  };
  assert.equal(salaryWorkedSeconds(8 * 3600, live), 0);
  assert.equal(salaryWorkedSeconds(10 * 3600, live), 3600);
  assert.equal(salaryWorkedSeconds(12 * 3600 + 30 * 60, live), 3 * 3600);
  assert.equal(salaryWorkedSeconds(15 * 3600, live), 4 * 3600);
  assert.equal(salaryWorkedSeconds(19 * 3600, live), 6 * 3600);
});

test('live snapshot advances per second and switches to gross or net', /* 验证实时快照逐秒累加及税前税后换算。 */ () => {
  const gross = liveSalarySnapshot(summary, 10 * 3600, false);
  assert.equal(gross.earned, 7200);
  assert.equal(gross.dailyTotal, 57600);
  assert.equal(gross.progress, 0.125);
  assert.equal(gross.phase, 'working');
  assert.equal(gross.minutesRemaining, 510);

  const net = liveSalarySnapshot(summary, 10 * 3600, true);
  assert.equal(net.earned, 5760);
  assert.equal(net.dailyTotal, 46080);
});

test('live snapshot pauses during lunch and personal leave', /* 验证休息与事假期间阶段暂停但进度不变。 */ () => {
  const lunch = liveSalarySnapshot(summary, 12 * 3600 + 30 * 60, false);
  assert.equal(lunch.phase, 'lunch_break');
  assert.equal(lunch.pauseReason, 'break');
  assert.equal(lunch.progress, 180 / 480);

  const leaveSummary = {
    ...summary,
    live: { ...liveSchedule, has_partial_leave: true, leave_start_minutes: 14 * 60, leave_end_minutes: 16 * 60 },
  };
  const leave = liveSalarySnapshot(leaveSummary, 15 * 3600, false);
  assert.equal(leave.phase, 'lunch_break');
  assert.equal(leave.pauseReason, 'leave');
  assert.equal(leave.progress, 240 / 480);
});

test('rest days use the backend static snapshot', /* 验证休息日沿用后端返回的静态快照。 */ () => {
  const rest = {
    ...summary,
    live: { ...liveSchedule, mode: 'rest' },
    today: { earned: 100000, daily_total: 100000, progress: 1, phase: 'rest_day', minutes_remaining: 0 },
    today_net: { earned: 80000, daily_total: 80000, progress: 1, phase: 'rest_day', minutes_remaining: 0 },
  };
  assert.equal(liveSalarySnapshot(rest, 10 * 3600, true).earned, 80000);
  assert.equal(liveSalarySnapshot(rest, 10 * 3600, false).phase, 'rest_day');
});

test('settings response converts cents and snake_case into a full write payload', /* 验证计薪配置响应到写入请求的字段和金额转换。 */ () => {
  const payload = salarySettingsToInput({
    version: 3,
    monthly_salary: 1200050,
    work_start_minutes: 540,
    work_end_minutes: 1110,
    breaks: [{ name: '午休', start_minutes: 720, end_minutes: 780 }],
    workdays: [1, 2, 3, 4, 5],
    overtime_multiplier: 2,
    early_off_weekdays: [{ weekday: 5, end_minutes: 1020 }],
    early_off_dates: [{ date: '2026-12-31', end_minutes: 960 }],
    payday: 15,
    start_date: null,
    payroll: {
      is_enabled: true,
      display_net: true,
      city: 'custom',
      social_base_mode: 'custom',
      social_base: 1000000,
      social_base_min: 300000,
      social_base_max: 1500000,
      housing_fund_base_mode: 'same_as_social_base',
      housing_fund_base: 1000000,
      housing_fund_base_min: 0,
      housing_fund_base_max: 0,
      pension_percent: 8,
      medical_percent: 2,
      medical_fixed_amount: 500,
      unemployment_percent: 0.5,
      housing_fund_percent: 7,
      special_deductions: 150000,
      other_deductions: 2000,
      social_insurance_start_mode: 'hire_month',
    },
  });

  assert.equal(payload.version, 3);
  assert.equal(payload.monthlySalary, 12000.5);
  assert.equal(payload.breaks[0].startMinutes, 720);
  assert.equal(payload.earlyOffWeekdays[0].endMinutes, 1020);
  assert.equal(payload.earlyOffDates[0].date, '2026-12-31');
  assert.equal(payload.startDate, '');
  assert.equal(payload.payroll.socialBase, 10000);
  assert.equal(payload.payroll.socialBaseMax, 15000);
  assert.equal(payload.payroll.medicalFixedAmount, 5);
  assert.equal(payload.payroll.specialDeductions, 1500);
  assert.equal(payload.payroll.otherDeductions, 20);
});

test('calendar grid starts on Monday and marks holidays and manual records', /* 验证月历首日偏移、整周补齐和短标签。 */ () => {
  const day = (value, extra = {}) => ({ date: `2026-12-${String(value).padStart(2, '0')}`, day: value, weekday: 4, kind: 'workday', is_today: false, record: null, ...extra });
  const cells = salaryCalendarCells([day(3), day(4), day(5)]);
  assert.equal(cells.length, 7);
  assert.deepEqual(cells.slice(0, 3), [null, null, null]);
  assert.equal(cells[3].day, 3);

  assert.deepEqual(salaryDayMark(day(1, { kind: 'holiday', holiday_name: '元旦' })), { label: '元旦', tone: 'holiday' });
  assert.deepEqual(salaryDayMark(day(2, { kind: 'holiday', holiday_name: '国庆节、中秋节' })), { label: '节', tone: 'holiday' });
  assert.deepEqual(salaryDayMark(day(3, { kind: 'adjusted_workday' })), { label: '补班', tone: 'adjusted' });
  assert.deepEqual(salaryDayMark(day(4, { record: { date: '2026-12-04', status: 'annual_leave', leave_start_minutes: 0, leave_end_minutes: 0, version: 1 } })), { label: '年假', tone: 'annual' });
});

test('money formatting keeps two decimal cent precision', /* 验证分金额格式化为两位小数人民币。 */ () => {
  assert.match(formatSalaryMoney(123456), /1,234\.56/);
  assert.match(formatSalaryMoney(-2550), /25\.50/);
});
