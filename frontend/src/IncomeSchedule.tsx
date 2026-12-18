// 收入安排按日期展示发放和归属，金额不参与日薪累计。
import { formatSalaryMoney, type SalaryCalendar } from "./salary";
import type { Cashflow } from "./income";

// amount 按原币金额展示预计净额。
function amount(event: Cashflow) {
  return (event.amount / 100).toLocaleString("zh-CN", { style: "currency", currency: event.currency });
}

// monthEvents 整理所选月的发薪、奖金及期权日期，未变现的归属只显示数量。
export function monthEvents(calendar: SalaryCalendar) {
  const { settings, days, month, income } = calendar;
  const events: Array<{ date: string; label: string; detail: string }> = [];
  const payday = days[Math.min(settings.payday, days.length) - 1];
  if (
    payday &&
    settings.monthly_salary > 0 &&
    (!settings.start_date || settings.start_date.slice(0, 7) < month)
  ) {
    events.push({ date: payday.date, label: "发薪", detail: "上月工资" });
  }
  for (const event of calendar.events) {
    if (event.kind === "bonus")
      events.push({ date: event.date, label: "奖金", detail: (event.name || "年终奖")+" · 预计到手 " + amount(event) });
  }
  for (const grant of income.options) {
    for (const batch of grant.batches ?? []) {
      const vest = batch.vestDate;
      const cash = batch.cashMode === "date" ? batch.cashDate : batch.cashMode === "immediate" ? vest : "";
      const detail = grant.name + " · " + batch.quantity + " 份";
      if (vest.startsWith(month))
        events.push({ date: vest, label: cash === vest ? "归属变现" : "归属", detail });
      if (cash && cash !== vest && cash.startsWith(month)) events.push({ date: cash, label: "变现", detail });
    }
  }
  return events.sort(/* 同日保留全部安排。 */ (a, b) => a.date.localeCompare(b.date));
}

// IncomeSchedule 合并近期工资和额外收入，按时间排序，保留每笔款项的口径。
export function IncomeSchedule({ calendar, net }: { calendar: SalaryCalendar; net: boolean }) {
  const { income, summary, settings } = calendar;
  const until = String(Number(summary.date.slice(0, 4)) + 1) + summary.date.slice(4);
  const items = income.cashflows
    .filter(/* 限制在未来一年，避免远期奖金占满近期安排。 */ (e) => e.date <= until && (!e.key || !calendar.receipts[e.key]))
    .slice(0, 8)
    .map(
      /* 保留原币净额。 */ (e) => ({
        date: e.date,
        name: (e.name || "年终奖") + (e.kind === "option" ? " · 期权变现" : "") + " · 预计到手",
        value: amount(e),
      }),
    );
  for (const pay of summary.paydays) {
    if (
      !pay.payout || calendar.receipts["salary:"+pay.salary_month] ||
      !settings.monthly_salary ||
      (settings.start_date && settings.start_date.slice(0, 7) > pay.salary_month)
    )
      continue;
    const showNet = net && pay.net_pay != null;
    items.push({
      date: pay.payday,
      name: pay.salary_month + " 工资 · " + (showNet ? "预计到手" : "税前"),
      value: formatSalaryMoney(showNet ? pay.net_pay! : pay.payout.total),
    });
  }
  if (!items.length) return null;
  items.sort(/* 按预计发放日排列。 */ (a, b) => a.date.localeCompare(b.date));
  return (
    <article className="salary-card schedule-list">
      <h3>近期预计到账</h3>
      <p className="salary-card-note">
        按最近两次发薪和未来一年内的奖金、期权变现计划排序。到账后可在工资单中确认并关联存款。
      </p>
      {items.slice(0, 8).map(
        /* 同日不同款项分行展示。 */ (item, i) => (
          <div key={i}>
            <time>{item.date}</time>
            <span>{item.name}</span>
            <b>{item.value}</b>
          </div>
        ),
      )}
    </article>
  );
}
