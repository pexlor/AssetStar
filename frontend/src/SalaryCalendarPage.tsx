// 薪资日历页面：展示实时收入、税后拆解、发薪计划、月历和计薪设置。

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { focusPanel } from "./WealthUI";
import { LifetimeCard,PaySettings,PaySlips } from "./Payroll";
import type { Book } from "./accounts";
import { IncomePlanner } from "./IncomePlanner";
import { IncomeSchedule, monthEvents } from "./IncomeSchedule";
import type { IncomeInput } from "./income";
import { mutationHeaders } from "./mutations";
import {
  formatSalaryDuration,
  formatSalaryMoney,
  liveSalarySnapshot,
  parseSalaryTime,
  salaryCalendarCells,
  salaryDayMark,
  salaryDateTitle,
  salaryMonthTitle,
  salaryPaydayCountdown,
  salaryPhaseLabel,
  salarySettingsToInput,
  salaryTimeValue,
  salaryWeekdayName,
  shanghaiClock,
  shiftSalaryMonth,
  type SalaryCalendar,
  type SalaryCalendarDay,
  type SalaryDayStatus,
  type SalarySettings,
  type SalarySettingsInput,
  type SalaryPayrollInput,
  type SalaryLiveSchedule,
  type SalaryDisplaySnapshot,
} from "./salary";

const WEEKDAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"];
const WEEKDAY_OPTIONS = [1, 2, 3, 4, 5, 6, 7];

const STATUS_OPTIONS: Array<{ value: SalaryDayStatus | "default"; label: string; tone: string }> = [
  { value: "default", label: "默认", tone: "default" },
  { value: "workday", label: "加班", tone: "overtime" },
  { value: "off", label: "休息", tone: "off" },
  { value: "annual_leave", label: "年假", tone: "annual" },
  { value: "personal_leave_full", label: "事假·全天", tone: "leave" },
  { value: "personal_leave_part", label: "事假·时段", tone: "leave" },
];

const CITY_OPTIONS = [
  { value: "custom", label: "自定义基数" },
  { value: "shanghai", label: "上海预设" },
] as const;

const SOCIAL_BASE_OPTIONS = [
  { value: "monthly_gross", label: "按本月应发" },
  { value: "custom", label: "自定义基数" },
] as const;

const HOUSING_BASE_OPTIONS = [
  { value: "same_as_social_base", label: "同社保基数" },
  { value: "custom", label: "自定义基数" },
] as const;

const INSURANCE_START_OPTIONS = [
  { value: "hire_month", label: "入职当月" },
  { value: "next_month", label: "入职次月" },
] as const;

// SalaryCalendarPageProps 定义薪资页面接收的激活状态与登录失效回调。
type SalaryCalendarPageProps = {
  onBook:(book:Book)=>void;
  tab: string;
  onUnauthorized: () => void;
};

// SalaryDayEditorProps 定义日期出勤标记弹窗所需的只读数据和操作回调。
type SalaryDayEditorProps = {
  day: SalaryCalendarDay;
  saving: boolean;
  error: string;
  onClose: () => void;
  onSave: (status: SalaryDayStatus, leaveStartMinutes: number, leaveEndMinutes: number) => void;
  onClear: () => void;
};

// SalarySettingsDrawerProps 定义计薪设置抽屉所需的配置和保存结果回调。
type SalarySettingsDrawerProps = {
  group: "基本薪资" | "工作安排" | "税后估算";
  settings: SalarySettings;
  onClose: () => void;
  onUnauthorized: () => void;
  onSaved: (settings: SalarySettings) => void;
  onConflict: () => void;
};

// SalaryCalendarPage 承载薪资日历页面的实时收入、月历日期编辑、储蓄目标与分组设置卡片。
export default function SalaryCalendarPage({ tab, onUnauthorized,onBook }: SalaryCalendarPageProps) {
  const [month, setMonth] = useState(/* 首次进入展示上海当前月。 */ () => shanghaiClock(new Date()).month);
  const [calendar, setCalendar] = useState<SalaryCalendar | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [reloadToken, setReloadToken] = useState(0);
  const [useNet, setUseNet] = useState(true);
  const [now, setNow] = useState(/* 获取初始时刻。 */ () => new Date());
  const [settingsOpen, setSettingsOpen] = useState<SalarySettingsDrawerProps["group"]>();
  const [savingPlan,setSavingPlan]=useState(false);
  const events=useMemo(/* 日历事件只随配置和月份变化。 */ ()=>calendar ? monthEvents(calendar) : [],[calendar]);
  const [editingDay, setEditingDay] = useState<SalaryCalendarDay | null>(null);
  const [daySaving, setDaySaving] = useState(false);
  const [dayError, setDayError] = useState("");
  const [toast, setToast] = useState("");
  const initializedDisplay = useRef(false);
  const loadedOnce = useRef(false);
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;

  useEffect(/* 仅在薪资页面激活时每秒更新一次当前时间，隐藏页面时停止计时。 */ () => {
    setToast("");
    setSettingsOpen(undefined);
    setEditingDay(null);
    if (tab!=="#income") return;
    setNow(new Date());
    const timer = window.setInterval(/* 每秒推进一次实时收入展示。 */ () => setNow(new Date()), 1000);
    return /* 离开页面或卸载时停止秒级刷新。 */ () => window.clearInterval(timer);
  }, [tab]);

  useEffect(/* 页面激活、切换月份或请求刷新时读取薪资月历，取消过期请求。 */ () => {
    const controller = new AbortController();
    if (!loadedOnce.current) setLoading(true);
    else setRefreshing(true);
    setLoadError("");
    fetch(`/api/salary-calendar?month=${encodeURIComponent(month)}`, { signal: controller.signal })
      .then(async (response) => {
        if (response.status === 401) {
          unauthorizedRef.current();
          return null;
        }
        const data = await response.json().catch(/* 非 JSON 错误仍输出统一的读取失败提示。 */ () => ({})) as SalaryCalendar & { error?: string };
        if (!response.ok) throw new Error(data.error || "读取薪资日历失败");
        return data;
      })
      .then((data) => {
        if (!data || controller.signal.aborted) return;
        loadedOnce.current = true;
        setCalendar(data);
        if (!initializedDisplay.current) {
          setUseNet(data.settings.payroll.is_enabled && data.settings.payroll.display_net);
          initializedDisplay.current = true;
        }
      })
      .catch((error) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : "读取薪资日历失败");
      })
      .finally(() => {
        if (controller.signal.aborted) return;
        setLoading(false);
        setRefreshing(false);
      });
    return /* 月份或刷新标记变化时取消上次请求。 */ () => controller.abort();
  }, [month, reloadToken]);

  const clock = useMemo(/* 按固定东八区口径计算当前上海日期和秒数。 */ () => shanghaiClock(now), [now]);

  useEffect(/* 页面跨过零点后自动重新读取，避免继续展示昨日的薪资快照。 */ () => {
    if (!calendar || calendar.summary.date === clock.date) return;
    setReloadToken(value => value + 1);
  }, [calendar, clock.date]);

  useEffect(/* 操作提示显示数秒后自动收起。 */ () => {
    if (!toast) return;
    const timer = window.setTimeout(/* 自动清除本次操作提示。 */ () => setToast(""), 2600);
    return /* 更换提示或卸载时清理旧定时器。 */ () => window.clearTimeout(timer);
  }, [toast]);

  const summary = calendar?.summary;
  const payrollEnabled = calendar?.settings.payroll.is_enabled ?? false;
  const displayNet = payrollEnabled && useNet;
  const snapshot = useMemo(/* 根据当前时刻和计薪口径生成实时收入快照。 */ () => {
    if (!summary) return null;
    return liveSalarySnapshot(summary, clock.secondsOfDay, displayNet, clock.date === summary.date);
  }, [summary, clock.secondsOfDay, clock.date, displayNet]);

  // changeMonth 切换上一个月或下一个月；读取中禁用，避免重复请求。
  function changeMonth(delta: number) {
    if (refreshing) return;
    setMonth(current => shiftSalaryMonth(current, delta));
  }

  // returnToToday 返回当前上海月份；若已在该月份则刷新数据。
  function returnToToday() {
    if (refreshing) return;
    const todayMonth = shanghaiClock(new Date()).month;
    if (todayMonth === month) setReloadToken(value => value + 1);
    else setMonth(todayMonth);
  }

  // openDayEditor 打开某天的出勤标记弹窗并清理上次错误。
  function openDayEditor(day: SalaryCalendarDay) {
    setDayError("");
    setEditingDay(day);
  }

  // saveDay 保存当前正在编辑日期的出勤标记，并处理版本冲突与登录失效。
  async function saveDay(status: SalaryDayStatus, leaveStartMinutes: number, leaveEndMinutes: number) {
    if (!editingDay) return;
    const date = editingDay.date;
    setDaySaving(true);
    setDayError("");
    try {
      const response = await fetch("/api/salary-calendar/days", {
        method: "PUT",
        headers: mutationHeaders(),
        body: JSON.stringify({
          date,
          version: editingDay.record?.version ?? 0,
          status,
          leaveStartMinutes: status === "personal_leave_part" ? leaveStartMinutes : 0,
          leaveEndMinutes: status === "personal_leave_part" ? leaveEndMinutes : 0,
        }),
      });
      if (response.status === 401) {
        unauthorizedRef.current();
        return;
      }
      const data = await response.json().catch(/* 非 JSON 错误仍按统一提示处理。 */ () => ({})) as { error?: string };
      if (response.status === 409) {
        setEditingDay(null);
        setReloadToken(value => value + 1);
        setToast("该日期记录已变化，已重新载入最新月历");
        return;
      }
      if (!response.ok) throw new Error(data.error || "保存出勤标记失败");
      setEditingDay(null);
      setReloadToken(value => value + 1);
      setToast(`已更新 ${salaryDateTitle(date)} 的出勤标记`);
    } catch (error) {
      setDayError(error instanceof Error ? error.message : "保存出勤标记失败");
    } finally {
      setDaySaving(false);
    }
  }

  // clearDay 清除当前编辑日期的手工出勤标记。
  async function clearDay() {
    if (!editingDay) return;
    if (!editingDay.record) {
      setEditingDay(null);
      return;
    }
    const date = editingDay.date;
    const version = editingDay.record.version;
    setDaySaving(true);
    setDayError("");
    try {
      const response = await fetch("/api/salary-calendar/days", {
        method: "DELETE",
        headers: mutationHeaders(),
        body: JSON.stringify({ date, version }),
      });
      if (response.status === 401) {
        unauthorizedRef.current();
        return;
      }
      const data = await response.json().catch(/* 非 JSON 错误仍按统一提示处理。 */ () => ({})) as { error?: string };
      if (response.status === 409 || response.status === 404) {
        setEditingDay(null);
        setReloadToken(value => value + 1);
        setToast("该日期记录已变化，已重新载入最新月历");
        return;
      }
      if (!response.ok) throw new Error(data.error || "清除出勤标记失败");
      setEditingDay(null);
      setReloadToken(value => value + 1);
      setToast(`已清除 ${salaryDateTitle(date)} 的出勤标记`);
    } catch (error) {
      setDayError(error instanceof Error ? error.message : "清除出勤标记失败");
    } finally {
      setDaySaving(false);
    }
  }

  // savePlan 提交独立的目标、奖金或期权草稿，成功后刷新同一份收入数据。
  async function savePlan(input:IncomeInput) {
    setSavingPlan(true);
    try {
      const res=await fetch("/api/income",{method:"PATCH",headers:mutationHeaders(),body:JSON.stringify(input)});
      if(res.status===401){onUnauthorized();return;}
      const data=await res.json();
      if(!res.ok) throw new Error(data.error || "保存失败，请重试");
      setReloadToken(/* 重新读取全部视图。 */ n=>n+1);
      setToast("收入设置已保存");
    }finally{setSavingPlan(false);}
  }

  // handleSettingsSaved 应用保存后的计薪配置并重新读取月历。
  function handleSettingsSaved(saved: SalarySettings) {
    setUseNet(saved.payroll.is_enabled && saved.payroll.display_net);
    setSettingsOpen(undefined);
    setReloadToken(value => value + 1);
    setToast("计薪设置已保存");
  }

  // handleSettingsConflict 处理配置版本冲突，关闭抽屉并刷新最新配置。
  function handleSettingsConflict() {
    setSettingsOpen(undefined);
    setReloadToken(value => value + 1);
    setToast("计薪设置已变化，已重新载入最新配置");
  }

  if (!calendar && loading) {
    return <div className="salary-state-card"><span className="loading-line"><span /></span><p>正在读取薪资日历…</p></div>;
  }

  if (!calendar && loadError) {
    return <div className="salary-state-card salary-state-error">
      <strong>薪资日历暂时无法读取</strong>
      <p>{loadError}</p>
      <button className="primary-button compact" type="button" onClick={/* 重新发起月历读取请求。 */ () => setReloadToken(value => value + 1)}>重新读取</button>
    </div>;
  }

  if (!calendar || !summary || !snapshot) return null;

  const weekAmount = displayNet ? summary.week_net : summary.week_gross;
  const monthAmount = displayNet ? summary.month_net : summary.month_gross;
  const liveDelta=Math.round(liveSalarySnapshot(summary,clock.secondsOfDay,payrollEnabled,clock.date===summary.date).earned)-(payrollEnabled?summary.today_net:summary.today).earned;
  const averageDaily = displayNet ? summary.average_daily_net : summary.average_daily_gross;
  const baseDaily = displayNet ? summary.base_daily_gross * summary.net_ratio : summary.base_daily_gross;
  const overtimeDaily = displayNet ? summary.overtime_daily_gross * summary.net_ratio : summary.overtime_daily_gross;
  const monthTitle = salaryMonthTitle(calendar.month);
  const settings = calendar.settings;

  const {income}=calendar;
  const conflict=settings.income_salary!=null || !!settings.bonus_start;
  const firstPay=summary.paydays.find(/* 入职前的工资不列入待发放。 */ p=>!calendar.receipts["salary:"+p.salary_month] && (!settings.start_date || p.salary_month>=settings.start_date.slice(0,7)));
  const net=summary.payroll?.net_pay;
  const configured=settings.monthly_salary>0;
  const plan=refreshing || savingPlan || !!loadError;
  const openBasic=/* 复用基本薪资抽屉。 */ () => setSettingsOpen("基本薪资");

  return <>
    {loadError && <div className="salary-inline-error" role="alert">{loadError}
      <button onClick={/* 重新加载完整收入数据。 */ ()=>setReloadToken(/* 重新读取全部视图。 */ n=>n+1)}>重试</button>
    </div>}
    {conflict ? <article className="salary-card income-summary">
      <h2>请确认原有收入设置</h2>
      <p>月收入记录和薪资日历的设置不同。确认前会保留两边的原值。</p>
      {settings.income_salary!=null && <p>税前月薪 · 月收入记录 {formatSalaryMoney(settings.income_salary)} / 薪资日历 {formatSalaryMoney(settings.monthly_salary)}</p>}
      {settings.bonus_start && <p>入职日期 · 年终奖 {settings.bonus_start} / 薪资日历 {settings.start_date}</p>}
      <button className="income-primary" disabled={plan} onClick={openBasic}>核对并选择</button>
    </article> : <>
    {tab==="#income-settings" && <article className="income-settings" id="income-settings">
      <section className="salary-card income-summary">
        <div className="income-row">
          <h2>基本薪资</h2>
          <button className="income-primary" disabled={plan} onClick={openBasic}>{configured?"修改基本薪资":"设置基本薪资"}</button>
        </div>
        <dl className="income-metrics">
          <div><dt>税前月薪</dt><dd>{configured ? formatSalaryMoney(settings.monthly_salary) : "未设置"}</dd></div>
          <div><dt>入职日期</dt><dd>{settings.start_date || "未设置"}</dd></div>
          <div><dt>发薪日 · 发上月工资</dt><dd>每月 {settings.payday} 日</dd></div>
        </dl>
      </section>
      <div className="income-summary income-rules">
        <PaySettings calendar={calendar} disabled={plan} save={savePlan}/>
        <section className="salary-card income-row"><div><h3>工作安排</h3>
          <p>{salaryTimeValue(settings.work_start_minutes)} – {salaryTimeValue(settings.work_end_minutes)} · 每周 {settings.workdays.length} 天 <span style={{whiteSpace:"nowrap"}}>· 加班 {settings.overtime_multiplier} 倍</span></p>
        </div><button disabled={plan} onClick={/* 仅打开工作规则。 */ ()=>setSettingsOpen("工作安排")}>编辑工作安排</button></section>
        <section className="salary-card income-row"><div><h3>五险一金与个税</h3>
          <p>{payrollEnabled ? "已启用税后估算" : "未启用税后估算"}</p>
        </div><button disabled={plan} onClick={/* 仅打开扣除规则。 */ ()=>setSettingsOpen("税后估算")}>编辑税后估算</button></section>
      </div>
      <IncomePlanner receipts={calendar.receipts} income={income} startDate={settings.start_date ?? ""} saving={plan} onSave={savePlan}/>
    </article>}

    {tab==="#savings" && <>
      <IncomePlanner savingsOnly income={income} startDate={settings.start_date ?? ""} saving={plan} onSave={savePlan}/>
      <div className="salary-stat-grid savings-grid">
        <article className="salary-stat-card"><span>每月计划储蓄</span><strong>{income.monthly_savings ? formatSalaryMoney(income.monthly_savings) : "未设置"}</strong></article>
        <article className="salary-stat-card"><span>本月预计到手</span><strong>{net != null && net > 0 ? formatSalaryMoney(net) : "—"}</strong></article>
        <article className="salary-stat-card"><span>计划可支配</span><strong>{net != null && net > 0 ? formatSalaryMoney(net - income.monthly_savings) : "—"}</strong></article>
        <article className="salary-stat-card"><span>目标储蓄率</span><strong>{net != null && net > 0 ? (income.monthly_savings / net * 100).toFixed(1) + "%" : "—"}</strong></article>
      </div>
      {(net == null || net <= 0) && <p className="salary-card-note">暂无本月税后收入估算。</p>}
    </>}
    {tab==="#payslips" && <PaySlips calendar={calendar} disabled={plan} onBook={onBook} onUnauthorized={onUnauthorized} selectMonth={setMonth} refresh={()=>{setReloadToken(n=>n+1);setToast("工资单已更新")}}/>}
    {tab==="#income" && !configured && <article className="salary-card income-summary">
      <h2>先设置税前月薪</h2><p>设置后可查看实时收入和发薪计划。</p>
      <button className="income-primary" disabled={plan} onClick={openBasic}>设置基本薪资</button>
    </article>}
    {tab==="#income" && !configured && settings.start_date && <LifetimeCard calendar={calendar} liveDelta={liveDelta} openBasic={openBasic}/>}
    {tab==="#income" && configured && <>
    <div className="salary-toolbar">
      <div><h2>本月收入</h2></div>
      <div className="salary-toolbar-actions">
        {payrollEnabled ? <div className="segmented salary-mode-switch" role="group" aria-label="计薪口径">
          <button type="button" className={!displayNet ? "active" : ""} onClick={/* 切换为税前口径。 */ () => setUseNet(false)}>税前</button>
          <button type="button" className={displayNet ? "active" : ""} onClick={/* 切换为税后口径。 */ () => setUseNet(true)}>税后</button>
        </div> : <span className="salary-mode-hint">未启用税后估算，当前按税前展示</span>}

      </div>
    </div>

    <div className="salary-overview-grid">
      <article className={`salary-hero${displayNet ? " is-net" : ""}`}>
        <div className="salary-hero-head">
          <span>{displayNet ? "今日已赚（税后估算）" : "今日已赚"}</span>
          <span className="salary-phase-chip">{salaryPhaseLabel(snapshot.phase)}</span>
        </div>
        <strong className="salary-hero-amount">{formatSalaryMoney(snapshot.earned)}</strong>
        <div className="salary-progress" aria-label={`今日计薪进度 ${(snapshot.progress * 100).toFixed(1)}%`}>
          <i style={{ width: `${Math.min(100, Math.max(0, snapshot.progress * 100)).toFixed(2)}%` }} />
        </div>
        <div className="salary-hero-foot">
          <span>全天 {formatSalaryMoney(snapshot.dailyTotal)}</span>
          <span>{salarySnapshotNote(snapshot, summary.live, clock.minutesOfDay, displayNet)}</span>
        </div>
        <div className="salary-hero-progress-label">已完成 {(snapshot.progress * 100).toFixed(1)}%</div>
      </article>

      <article className="salary-card salary-today-card">
        <h3>今日计薪口径</h3>
        <dl className="salary-fact-list">
          <div><dt>当前方式</dt><dd>{displayNet ? "税后估算" : payrollEnabled ? "税前" : "税前（未启用税后估算）"}</dd></div>
          <div><dt>满勤日薪</dt><dd>{formatSalaryMoney(baseDaily)}</dd></div>
          <div><dt>加班日薪</dt><dd>{formatSalaryMoney(overtimeDaily)}</dd></div>
          <div><dt>本月有薪天数</dt><dd>{summary.paid_days_in_month} 天</dd></div>
        </dl>
      </article>
    </div>

    <div className="salary-stat-grid">
      <article className="salary-stat-card">
        <span>{displayNet ? "本周已赚（税后）" : "本周已赚"}</span>
        <strong>{formatSalaryMoney(weekAmount)}</strong>
      </article>
      <article className="salary-stat-card">
        <span>{displayNet ? "本月已赚（税后）" : "本月已赚"}</span>
        <strong>{formatSalaryMoney(monthAmount)}</strong>
      </article>
      <article className="salary-stat-card">
        <span>{displayNet ? "本月日均（税后）" : "本月日均收入"}</span>
        <strong>{formatSalaryMoney(averageDaily)}</strong>
      </article>
      <article className="salary-stat-card">
        <span>{displayNet ? "本月预计到手" : "本月预计应发"}</span>
        <strong>{formatSalaryMoney((displayNet ? net : summary.payout?.total) ?? 0)}</strong>
      </article>
    </div>

    <div className="salary-detail-grid">
      <article className="salary-card salary-payday-card">
        <span className="card-kicker">发薪计划</span>
        <h3>距离下次发薪</h3>
        {firstPay ? <div className="salary-countdown">
          <strong>{salaryPaydayCountdown(firstPay.days_remaining)}</strong>
          <span>{salaryDateTitle(firstPay.payday)} · {salaryMonthTitle(firstPay.salary_month)}工资</span>
        </div> : <p>暂无近期发薪计划</p>}
        <a className="slip-link" href="#payslips">查看工资单与确认到账 →</a>
        {firstPay?.payout && <p className="salary-card-note">该期预计{displayNet && firstPay.net_pay!=null?"到手":"应发"} {formatSalaryMoney(displayNet && firstPay.net_pay!=null?firstPay.net_pay:firstPay.payout.total)}</p>}
      </article>
      <article className="salary-card salary-breakdown-card">
        <span className="card-kicker">工资构成</span>
        <h3>{displayNet?"本月预计到手":"本月预计应发"}</h3>
        <strong className="salary-cumulative-amount">{formatSalaryMoney(displayNet && net!=null?net:summary.payout?.total??0)}</strong>
        {summary.payout && <p className="salary-card-note">基本月薪 {formatSalaryMoney(summary.payout.base)} · 加班 {formatSalaryMoney(summary.payout.overtime)}</p>}
        <details><summary>查看工资明细</summary>
        <p className="salary-card-note">法定节假日带薪，年假整日记薪，事假按时段扣除，休息日不计薪。</p>
        <dl className="salary-breakdown-list">
          {summary.payout && <>
            <div><dt>基本月薪</dt><dd>{formatSalaryMoney(summary.payout.base)}</dd></div>
            <div><dt>加班收入</dt><dd>+ {formatSalaryMoney(summary.payout.overtime)}</dd></div>
            <div><dt>未出勤扣款</dt><dd>− {formatSalaryMoney(summary.payout.leave_deduction)}</dd></div>
            <div><dt>应发工资</dt><dd>{formatSalaryMoney(summary.payout.total)}</dd></div>
          </>}
          {payrollEnabled && summary.payroll && <>
          <div><dt>个人社保</dt><dd>− {formatSalaryMoney(summary.payroll.social_insurance)}</dd></div>
          <div><dt>个人公积金</dt><dd>− {formatSalaryMoney(summary.payroll.housing_fund)}</dd></div>
          <div><dt>个人所得税</dt><dd>− {formatSalaryMoney(summary.payroll.income_tax)}</dd></div>
          <div className="salary-breakdown-total"><dt>预计到手</dt><dd>{formatSalaryMoney(summary.payroll.net_pay)}</dd></div>
          </>}
        </dl>
        {summary.payroll && <p className="salary-card-note">累计应纳税所得额 {formatSalaryMoney(summary.payroll.cumulative_taxable_income)} · 累计已预扣 {formatSalaryMoney(summary.payroll.cumulative_tax_withheld)}</p>}
        </details>
      </article>

      <LifetimeCard calendar={calendar} liveDelta={liveDelta} openBasic={openBasic}/>
    </div>

    </>}
    {tab==="#income" && <IncomeSchedule calendar={calendar} />}
    {tab==="#salary" && <article id="salary" className="salary-card salary-calendar-card" aria-busy={refreshing}>
      <div className="salary-calendar-head">
        <div>
          <span className="card-kicker">计薪日历</span>
          <h3>{monthTitle}</h3>
        </div>
        <div className="salary-calendar-nav">
          <button type="button" aria-label="上个月" disabled={refreshing} onClick={/* 切换到上一个月。 */ () => changeMonth(-1)}>‹</button>
          <button type="button" className="salary-calendar-today" disabled={refreshing} onClick={returnToToday}>今天</button>
          <button type="button" aria-label="下个月" disabled={refreshing} onClick={/* 切换到下一个月。 */ () => changeMonth(1)}>›</button>
        </div>
      </div>
      <div className={`salary-calendar-grid${refreshing ? " is-refreshing" : ""}`}>
        {WEEKDAY_LABELS.map(/* 渲染周一至周日的月历表头。 */ label => <span className="salary-weekday" key={label}>{label}</span>)}
        {salaryCalendarCells(calendar.days).map(/* 将月历单元格渲染为可点击的日期按钮。 */ (day, index) => {
          if (!day) return <span className="salary-day salary-day-empty" key={`blank-${index}`} aria-hidden="true" />;
          const mark = salaryDayMark(day);
          const entries=events.filter(/* 匹配同日的非考勤安排。 */ item=>item.date===day.date);
          const title = day.holiday_name ? `${salaryDateTitle(day.date)} · ${day.holiday_name}` : salaryDateTitle(day.date);
          return <button
            type="button"
            key={day.date}
            title={[title,...entries.map(/* 补充安排说明。 */ item=>item.detail)].join(" · ")}
            className={`salary-day salary-tone-${mark.tone}${day.is_today ? " is-today" : ""}${day.record ? " is-marked" : ""}`}
            onClick={/* 打开该日期的出勤标记编辑弹窗。 */ () => openDayEditor(day)}
          >
            <strong>{day.day}</strong>
            <span>{mark.label}</span>
            {entries.length>0 && <small>{entries.length>1 ? entries.length+"项" : entries[0].label}</small>}
          </button>;
        })}
      </div>
      <div className="salary-calendar-legend" aria-label="月历图例">
        <span><i className="salary-dot salary-tone-workday" />班</span>
        <span><i className="salary-dot salary-tone-rest" />休</span>
        <span><i className="salary-dot salary-tone-overtime" />加班</span>
        <span><i className="salary-dot salary-tone-annual" />年假</span>
        <span><i className="salary-dot salary-tone-leave" />事假</span>
        <span><i className="salary-dot salary-tone-adjusted" />补班</span>
        <span><i className="salary-dot salary-tone-holiday" />节假日</span>
      </div>
      {calendar.month_payout && settings.monthly_salary>0 && <p className="salary-card-note">本月预计应发 {formatSalaryMoney(calendar.month_payout.total)} · {payoutAdjustment(calendar.month_payout)}</p>}
      {events.length>0 && <div className="schedule-list"><h3>本月发放与归属安排</h3>
        {events.map(/* 同日安排单独列出，不参与计薪。 */ (event,i)=><div key={i}><time>{event.date}</time><span>{event.detail}</span><b>{event.label}</b></div>)}
      </div>}
    </article>}
    </>}

    {editingDay && <SalaryDayEditor
      day={editingDay}
      saving={daySaving}
      error={dayError}
      onClose={/* 关闭出勤标记弹窗。 */ () => setEditingDay(null)}
      onSave={/* 提交所选日期的出勤状态。 */ (status, start, end) => void saveDay(status, start, end)}
      onClear={/* 清除所选日期的手工标记。 */ () => void clearDay()}
    />}

    {settingsOpen && <SalarySettingsDrawer
      group={settingsOpen}
      key={`salary-settings-${settings.version}-${settings.income_version}`}
      settings={settings}
      onClose={/* 关闭计薪设置抽屉。 */ () => setSettingsOpen(undefined)}
      onUnauthorized={onUnauthorized}
      onSaved={handleSettingsSaved}
      onConflict={handleSettingsConflict}
    />}

    {toast && <div key={toast} className="toast salary-toast" role="status">{toast}</div>}
  </>;
}

// salarySnapshotNote 根据阶段和当前时间生成今日计薪说明。
function salarySnapshotNote(snapshot: SalaryDisplaySnapshot, live: SalaryLiveSchedule, minutesOfDay: number, useNet: boolean) {
  switch (snapshot.phase) {
    case "before_work":
      return `距离上班还有 ${formatSalaryDuration(Math.max(0, live.work_start_minutes - minutesOfDay))}`;
    case "working":
      return `距离下班还有 ${formatSalaryDuration(snapshot.minutesRemaining)}`;
    case "lunch_break": {
      if (snapshot.pauseReason === "leave") {
        return `事假时段 · 距结束 ${formatSalaryDuration(Math.max(0, live.leave_end_minutes - minutesOfDay))}`;
      }
      const currentBreak = live.breaks.find(/* 查找当前所在的休息时间段。 */ item => minutesOfDay >= item.start_minutes && minutesOfDay < item.end_minutes);
      return currentBreak ? `休息时段 · 距恢复 ${formatSalaryDuration(Math.max(0, currentBreak.end_minutes - minutesOfDay))}` : "休息时段 · 计时暂停";
    }
    case "after_work":
      return useNet ? "今日到手已结算" : "今日收入已结算";
    case "rest_day":
      return snapshot.dailyTotal > 0 ? "带薪假期，全天计薪" : "休息日不计薪";
  }
}

// payoutAdjustment 生成某次发薪的加班与未出勤调整说明。
function payoutAdjustment(payout: SalaryCalendar["summary"]["payout"]) {
  if (!payout) return "金额待估算";
  const parts: string[] = [];
  if (payout.overtime > 0) parts.push(`+ 加班 ${formatSalaryMoney(payout.overtime)}`);
  if (payout.leave_deduction > 0) parts.push(`− 未出勤 ${formatSalaryMoney(payout.leave_deduction)}`);
  return parts.length ? parts.join(" · ") : "全勤，无加减项";
}

// SalaryDayEditor 编辑某一天的加班、休息、年假或事假标记。
function SalaryDayEditor({ day, saving, error, onClose, onSave, onClear }: SalaryDayEditorProps) {
  const [status, setStatus] = useState<SalaryDayStatus | "default">(day.record?.status ?? "default");
  const [leaveStart, setLeaveStart] = useState(day.record?.status === "personal_leave_part" ? day.record.leave_start_minutes : 14 * 60);
  const [leaveEnd, setLeaveEnd] = useState(day.record?.status === "personal_leave_part" ? day.record.leave_end_minutes : 16 * 60);
  const [localError, setLocalError] = useState("");

  useEffect(/* 支持按 Escape 关闭日期编辑弹窗。 */ () => {
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !saving) onClose();
    }
    window.addEventListener("keydown", handleKey);
    return /* 卸载时移除键盘监听。 */ () => window.removeEventListener("keydown", handleKey);
  }, [onClose, saving]);

  // submit 校验时段事假的起止时间后提交出勤标记。
  function submit() {
    if (status === "default") return;
    if (status === "personal_leave_part" && leaveStart >= leaveEnd) {
      setLocalError("事假结束时间必须晚于开始时间");
      return;
    }
    setLocalError("");
    onSave(status, leaveStart, leaveEnd);
  }

  const message = localError || error;
  return <div className="modal-backdrop" onMouseDown={/* 仅点击遮罩空白处关闭弹窗。 */ event => event.target === event.currentTarget && !saving && onClose()}>
    <section ref={focusPanel} className="modal salary-day-modal" role="dialog" aria-modal="true" aria-labelledby="salary-day-title">
      <button className="modal-close" type="button" onClick={onClose} disabled={saving} aria-label="关闭">×</button>
      <span className="card-kicker">出勤标记</span>
      <h2 id="salary-day-title">{salaryDateTitle(day.date)} · {salaryWeekdayName(day.weekday)}</h2>
      <p>{day.holiday_name ? `${day.holiday_name} · ` : ""}选择当天实际的计薪状态；默认状态遵循工作日与法定节假日规则。</p>
      <div className="salary-status-grid">
        {STATUS_OPTIONS.map(/* 渲染每个可选出勤状态按钮。 */ option => <button
          type="button"
          key={option.value}
          disabled={saving}
          className={`salary-status-option salary-tone-${option.tone}${status === option.value ? " active" : ""}`}
          onClick={/* 选中该出勤状态。 */ () => { setStatus(option.value); setLocalError(""); }}
        >{option.label}</button>)}
      </div>
      {status === "personal_leave_part" && <div className="salary-leave-range">
        <label><span>事假开始</span><input type="time" step={60} value={salaryTimeValue(leaveStart)} disabled={saving} onChange={/* 更新事假开始时间。 */ event => { const value = parseSalaryTime(event.target.value); if (value !== null) setLeaveStart(value); }} /></label>
        <label><span>事假结束</span><input type="time" step={60} value={salaryTimeValue(leaveEnd)} disabled={saving} onChange={/* 更新事假结束时间。 */ event => { const value = parseSalaryTime(event.target.value); if (value !== null) setLeaveEnd(value); }} /></label>
      </div>}
      {message && <p className="salary-form-error" role="alert">{message}</p>}
      <div className="salary-modal-actions">
        {day.record ? <button type="button" className="salary-text-danger" disabled={saving} onClick={onClear}>清除标记</button> : <span />}
        <div>
          <button type="button" className="salary-secondary-button" disabled={saving} onClick={onClose}>取消</button>
          <button type="button" className="primary-button compact" disabled={saving || status === "default"} onClick={submit}>{saving ? "保存中…" : "保存标记"}</button>
        </div>
      </div>
    </section>
  </div>;
}

// SalarySettingsDrawer 编辑完整计薪配置并提交到薪资设置接口。
function SalarySettingsDrawer({ group, settings, onClose, onUnauthorized, onSaved, onConflict }: SalarySettingsDrawerProps) {
  const [salaryChoice,setSalaryChoice]=useState("");
  const [dateChoice,setDateChoice]=useState("");
  const [draft, setDraft] = useState<SalarySettingsInput>(/* 将接口配置复制为可编辑的完整写入草稿。 */ () => salarySettingsToInput(settings));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;

  useEffect(/* 支持按 Escape 关闭计薪设置抽屉。 */ () => {
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !saving) onClose();
    }
    window.addEventListener("keydown", handleKey);
    return /* 卸载时移除键盘监听。 */ () => window.removeEventListener("keydown", handleKey);
  }, [onClose, saving]);

  // patchDraft 合并计薪配置草稿的顶层字段修改。
  function patchDraft(values: Partial<SalarySettingsInput>) {
    setDraft(current => ({ ...current, ...values }));
  }

  // patchPayroll 合并税后估算草稿的字段修改。
  function patchPayroll(values: Partial<SalaryPayrollInput>) {
    setDraft(current => ({ ...current, payroll: { ...current.payroll, ...values } }));
  }

  // toggleWorkday 切换每周工作日选择，并保持星期编号升序。
  function toggleWorkday(weekday: number) {
    setDraft(current => {
      const exists = current.workdays.includes(weekday);
      const workdays = exists ? current.workdays.filter(/* 移除取消勾选的星期。 */ item => item !== weekday) : [...current.workdays, weekday];
      return { ...current, workdays: workdays.sort(/* 按周一到周日排序。 */ (left, right) => left - right) };
    });
  }

  // updateBreak 修改指定休息时间段。
  function updateBreak(index: number, values: Partial<SalarySettingsInput["breaks"][number]>) {
    setDraft(current => ({ ...current, breaks: current.breaks.map(/* 仅合并指定索引的休息时段。 */ (item, itemIndex) => itemIndex === index ? { ...item, ...values } : item) }));
  }

  // addBreak 追加一个位于下班前一小时的默认休息时段。
  function addBreak() {
    setDraft(current => ({ ...current, breaks: [...current.breaks, { name: "休息", startMinutes: Math.max(current.workStartMinutes, current.workEndMinutes - 60), endMinutes: current.workEndMinutes }] }));
  }

  // updateEarlyWeekday 修改指定每周早下班规则。
  function updateEarlyWeekday(index: number, values: Partial<SalarySettingsInput["earlyOffWeekdays"][number]>) {
    setDraft(current => ({ ...current, earlyOffWeekdays: current.earlyOffWeekdays.map(/* 仅合并指定索引的每周早下班规则。 */ (item, itemIndex) => itemIndex === index ? { ...item, ...values } : item) }));
  }

  // addEarlyWeekday 追加一条默认每周早下班规则。
  function addEarlyWeekday() {
    setDraft(current => ({
      ...current,
      earlyOffWeekdays: [...current.earlyOffWeekdays, { weekday: current.workdays[0] ?? 1, endMinutes: Math.max(current.workStartMinutes, current.workEndMinutes - 60) }],
    }));
  }

  // updateEarlyDate 修改指定日期早下班规则。
  function updateEarlyDate(index: number, values: Partial<SalarySettingsInput["earlyOffDates"][number]>) {
    setDraft(current => ({ ...current, earlyOffDates: current.earlyOffDates.map(/* 仅合并指定索引的指定日期早下班规则。 */ (item, itemIndex) => itemIndex === index ? { ...item, ...values } : item) }));
  }

  // addEarlyDate 追加一条当天提前下班的默认规则。
  function addEarlyDate() {
    setDraft(current => ({
      ...current,
      earlyOffDates: [...current.earlyOffDates, { date: shanghaiClock(new Date()).date, endMinutes: Math.max(current.workStartMinutes, current.workEndMinutes - 60) }],
    }));
  }

  // submit 保存完整计薪配置，并区分版本冲突与普通输入错误。
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/salary-calendar/settings", {
        method: "PUT",
        headers: mutationHeaders(),
        body: JSON.stringify({ ...draft, version: settings.version, incomeVersion: settings.income_version,
          resolveSalary: !!salaryChoice, resolveDate: !!dateChoice, keepBonusDate: dateChoice==="separate",
          monthlySalary: salaryChoice==="income" ? settings.income_salary! / 100 : draft.monthlySalary,
          startDate: dateChoice==="bonus" ? settings.bonus_start : draft.startDate,
        }),
      });
      if (response.status === 401) {
        unauthorizedRef.current();
        return;
      }
      const data = await response.json().catch(/* 非 JSON 错误仍按统一提示处理。 */ () => ({})) as { settings?: SalarySettings; error?: string };
      if (response.status === 409) {
        onConflict();
        return;
      }
      if (!response.ok || !data.settings) throw new Error(data.error || "保存计薪设置失败");
      onSaved(data.settings);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "保存计薪设置失败");
    } finally {
      setSaving(false);
    }
  }

  return <div className="modal-backdrop salary-drawer-backdrop" onMouseDown={/* 仅点击遮罩空白处关闭设置抽屉。 */ event => event.target === event.currentTarget && !saving && onClose()}>
    <aside ref={focusPanel} className="salary-drawer" role="dialog" aria-modal="true" aria-labelledby="salary-settings-title">
      <button className="modal-close" type="button" onClick={onClose} disabled={saving} aria-label="关闭">×</button>
      <span className="card-kicker">计薪配置</span>
      <h2 id="salary-settings-title">{group}</h2>
      <p className="salary-drawer-intro">修改后会重新估算收入和发薪计划，已有出勤记录保持不变。</p>
      <form className="salary-settings-form" onSubmit={submit}>
        {group==="基本薪资" && <fieldset>
          <legend>基础与发薪</legend>
          <div className="salary-form-grid">
            {settings.income_salary!=null ? <label className="salary-field salary-field-wide"><span>选择统一的税前月薪</span>
              <select required value={salaryChoice} onChange={/* 只在确认时采用选择的来源。 */ e=>setSalaryChoice(e.target.value)}>
                <option value="">请选择工资来源</option>
                <option value="income">月收入记录 · {formatSalaryMoney(settings.income_salary)}</option>
                <option value="calendar">薪资日历 · {formatSalaryMoney(settings.monthly_salary)}</option>
              </select>
            </label> : <label className="salary-field"><span>税前月薪（元）</span><input required type="number" min="0" step="0.01" defaultValue={draft.monthlySalary || (settings.version ? 0 : "")} onChange={/* 更新税前月薪。 */ event => patchDraft({ monthlySalary: Number(event.target.value) })} /></label>}
            {settings.monthly_salary>0 && <p className="salary-card-note salary-field-wide">修改月薪从本月生效。补录往月或安排未来调薪，请使用「管理调薪」。</p>}
            <label className="salary-field"><span>每月发薪日</span><input required type="number" min="1" max="31" value={draft.payday} onChange={/* 更新每月发薪日。 */ event => patchDraft({ payday: Number(event.target.value) })} /></label>
            {settings.bonus_start ? <label className="salary-field salary-field-wide"><span>选择入职日期与奖金起算日</span>
              <select required value={dateChoice} onChange={/* 支持保留两个原始日期的不同含义。 */ e=>setDateChoice(e.target.value)}>
                <option value="">请选择日期处理方式</option>
                <option value="calendar">统一使用日历入职日 {settings.start_date}</option>
                <option value="bonus">统一使用奖金起算日 {settings.bonus_start}</option>
                <option value="separate">分别保留 · 入职 {settings.start_date}，奖金 {settings.bonus_start}</option>
              </select>
            </label> : <>
            <label className="salary-field"><span>入职日期（可选）</span><input type="date" value={draft.startDate} onChange={/* 更新入职日期。 */ event => patchDraft({ startDate: event.target.value })} /></label>
            <div className="salary-field salary-field-action"><span>累计收入</span>{draft.startDate ? <button type="button" className="salary-secondary-button" onClick={/* 清除入职日期。 */ () => patchDraft({ startDate: "" })}>清除入职日期</button> : <small>设置后显示入职以来累计收入</small>}</div>
            </>}
          </div>
        </fieldset>}

        {group==="工作安排" && <><fieldset>
          <legend>工作与休息</legend>
          <div className="salary-form-grid">
            <label className="salary-field"><span>上班时间</span><input type="time" step={60} value={salaryTimeValue(draft.workStartMinutes)} onChange={/* 更新上班时间。 */ event => { const value = parseSalaryTime(event.target.value); if (value !== null) patchDraft({ workStartMinutes: value }); }} /></label>
            <label className="salary-field"><span>下班时间</span><input type="time" step={60} value={salaryTimeValue(draft.workEndMinutes)} onChange={/* 更新下班时间。 */ event => { const value = parseSalaryTime(event.target.value); if (value !== null) patchDraft({ workEndMinutes: value }); }} /></label>
            <label className="salary-field"><span>加班倍数</span><input required type="number" min="0" max="100" step="0.1" value={draft.overtimeMultiplier} onChange={/* 更新加班日薪倍数。 */ event => patchDraft({ overtimeMultiplier: Number(event.target.value) })} /></label>
            <div className="salary-field salary-field-wide"><span>每周工作日</span><div className="salary-weekday-toggles">
              {WEEKDAY_OPTIONS.map(/* 渲染每周工作日切换按钮。 */ weekday => <button type="button" key={weekday} className={draft.workdays.includes(weekday) ? "active" : ""} onClick={/* 切换该星期的工作日状态。 */ () => toggleWorkday(weekday)}>{salaryWeekdayName(weekday)}</button>)}
            </div><small>周一至周五之外勾选的天按加班倍率计薪。</small></div>
          </div>
          <div className="salary-array-block">
            <div className="salary-array-head"><strong>休息时间（不计薪）</strong><button type="button" onClick={addBreak}>＋ 添加休息</button></div>
            {draft.breaks.map(/* 渲染休息时间段编辑行。 */ (item, index) => <div className="salary-array-row salary-break-row" key={`break-${index}`}>
              <input aria-label="休息名称" placeholder="名称" value={item.name} onChange={/* 更新休息时段名称。 */ event => updateBreak(index, { name: event.target.value })} />
              <input aria-label="休息开始时间" type="time" step={60} value={salaryTimeValue(item.startMinutes)} onChange={/* 更新休息开始时间。 */ event => { const value = parseSalaryTime(event.target.value); if (value !== null) updateBreak(index, { startMinutes: value }); }} />
              <span>至</span>
              <input aria-label="休息结束时间" type="time" step={60} value={salaryTimeValue(item.endMinutes)} onChange={/* 更新休息结束时间。 */ event => { const value = parseSalaryTime(event.target.value); if (value !== null) updateBreak(index, { endMinutes: value }); }} />
              <button type="button" aria-label="删除休息时段" onClick={/* 删除当前休息时段。 */ () => setDraft(current => ({ ...current, breaks: current.breaks.filter(/* 排除当前休息时段。 */ (_, itemIndex) => itemIndex !== index) }))}>×</button>
            </div>)}
          </div>
        </fieldset>

        <fieldset>
          <legend>早下班</legend>
          <p className="salary-form-hint">早下班当天日薪不变，收入按缩短后的工时加速到账；指定日期优先于每周规则。</p>
          <div className="salary-array-block">
            <div className="salary-array-head"><strong>每周固定规则</strong><button type="button" onClick={addEarlyWeekday}>＋ 添加每周规则</button></div>
            {draft.earlyOffWeekdays.map(/* 渲染每周早下班规则编辑行。 */ (item, index) => <div className="salary-array-row" key={`early-weekday-${index}`}>
              <select aria-label="早下班星期" value={item.weekday} onChange={/* 更新早下班星期。 */ event => updateEarlyWeekday(index, { weekday: Number(event.target.value) })}>{WEEKDAY_OPTIONS.map(/* 渲染星期选项。 */ weekday => <option key={weekday} value={weekday}>每周{salaryWeekdayName(weekday)}</option>)}</select>
              <input aria-label="每周早下班时间" type="time" step={60} value={salaryTimeValue(item.endMinutes)} onChange={/* 更新每周早下班时间。 */ event => { const value = parseSalaryTime(event.target.value); if (value !== null) updateEarlyWeekday(index, { endMinutes: value }); }} />
              <button type="button" aria-label="删除每周早下班规则" onClick={/* 删除当前每周早下班规则。 */ () => setDraft(current => ({ ...current, earlyOffWeekdays: current.earlyOffWeekdays.filter(/* 排除当前每周规则。 */ (_, itemIndex) => itemIndex !== index) }))}>×</button>
            </div>)}
          </div>
          <div className="salary-array-block">
            <div className="salary-array-head"><strong>指定日期</strong><button type="button" onClick={addEarlyDate}>＋ 添加指定日期</button></div>
            {draft.earlyOffDates.map(/* 渲染指定日期早下班规则编辑行。 */ (item, index) => <div className="salary-array-row" key={`early-date-${index}`}>
              <input aria-label="早下班日期" type="date" value={item.date} onChange={/* 更新早下班日期。 */ event => updateEarlyDate(index, { date: event.target.value })} />
              <input aria-label="指定日期早下班时间" type="time" step={60} value={salaryTimeValue(item.endMinutes)} onChange={/* 更新指定日期早下班时间。 */ event => { const value = parseSalaryTime(event.target.value); if (value !== null) updateEarlyDate(index, { endMinutes: value }); }} />
              <button type="button" aria-label="删除指定日期早下班规则" onClick={/* 删除当前指定日期早下班规则。 */ () => setDraft(current => ({ ...current, earlyOffDates: current.earlyOffDates.filter(/* 排除当前指定日期规则。 */ (_, itemIndex) => itemIndex !== index) }))}>×</button>
            </div>)}
          </div>
        </fieldset></>}

        {group==="税后估算" && <fieldset>
          <legend>税后估算</legend>
          <div className="salary-check-row">
            <label className="salary-check"><input type="checkbox" checked={draft.payroll.isEnabled} onChange={/* 切换税后估算开关。 */ event => patchPayroll({ isEnabled: event.target.checked })} /><span>启用税后估算</span></label>
            <label className="salary-check"><input type="checkbox" checked={draft.payroll.displayNet} disabled={!draft.payroll.isEnabled} onChange={/* 切换默认税前或税后展示。 */ event => patchPayroll({ displayNet: event.target.checked })} /><span>默认显示税后</span></label>
          </div>
          {draft.payroll.isEnabled && <>
            <div className="salary-form-grid">
              <label className="salary-field"><span>社保城市预设</span><select value={draft.payroll.city} onChange={/* 更新社保城市预设。 */ event => patchPayroll({ city: event.target.value as SalaryPayrollInput["city"] })}>{CITY_OPTIONS.map(/* 渲染城市预设选项。 */ option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
              <label className="salary-field"><span>社保基数方式</span><select value={draft.payroll.socialBaseMode} onChange={/* 更新社保基数方式。 */ event => patchPayroll({ socialBaseMode: event.target.value as SalaryPayrollInput["socialBaseMode"] })}>{SOCIAL_BASE_OPTIONS.map(/* 渲染社保基数方式选项。 */ option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
              {draft.payroll.socialBaseMode === "custom" && <label className="salary-field"><span>社保基数（元/月）</span><input type="number" min="0" step="0.01" value={draft.payroll.socialBase} onChange={/* 更新社保基数。 */ event => patchPayroll({ socialBase: Number(event.target.value) })} /></label>}
              <label className="salary-field"><span>公积金基数方式</span><select value={draft.payroll.housingFundBaseMode} onChange={/* 更新公积金基数方式。 */ event => patchPayroll({ housingFundBaseMode: event.target.value as SalaryPayrollInput["housingFundBaseMode"] })}>{HOUSING_BASE_OPTIONS.map(/* 渲染公积金基数方式选项。 */ option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
              {draft.payroll.housingFundBaseMode === "custom" && <label className="salary-field"><span>公积金基数（元/月）</span><input type="number" min="0" step="0.01" value={draft.payroll.housingFundBase} onChange={/* 更新公积金基数。 */ event => patchPayroll({ housingFundBase: Number(event.target.value) })} /></label>}
              <label className="salary-field"><span>社保开始时间</span><select value={draft.payroll.socialInsuranceStartMode} onChange={/* 更新社保开始时间。 */ event => patchPayroll({ socialInsuranceStartMode: event.target.value as SalaryPayrollInput["socialInsuranceStartMode"] })}>{INSURANCE_START_OPTIONS.map(/* 渲染社保开始时间选项。 */ option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
              <label className="salary-field"><span>养老比例（%）</span><input type="number" min="0" max="100" step="0.01" value={draft.payroll.pensionPercent} onChange={/* 更新养老比例。 */ event => patchPayroll({ pensionPercent: Number(event.target.value) })} /></label>
              <label className="salary-field"><span>医疗比例（%）</span><input type="number" min="0" max="100" step="0.01" value={draft.payroll.medicalPercent} onChange={/* 更新医疗比例。 */ event => patchPayroll({ medicalPercent: Number(event.target.value) })} /></label>
              <label className="salary-field"><span>失业比例（%）</span><input type="number" min="0" max="100" step="0.01" value={draft.payroll.unemploymentPercent} onChange={/* 更新失业比例。 */ event => patchPayroll({ unemploymentPercent: Number(event.target.value) })} /></label>
              <label className="salary-field"><span>公积金比例（%）</span><input type="number" min="0" max="100" step="0.01" value={draft.payroll.housingFundPercent} onChange={/* 更新公积金比例。 */ event => patchPayroll({ housingFundPercent: Number(event.target.value) })} /></label>
              <label className="salary-field"><span>医疗固定扣除（元/月）</span><input type="number" min="0" step="0.01" value={draft.payroll.medicalFixedAmount} onChange={/* 更新医疗固定扣除。 */ event => patchPayroll({ medicalFixedAmount: Number(event.target.value) })} /></label>
              <label className="salary-field"><span>专项附加扣除（元/月）</span><input type="number" min="0" step="0.01" value={draft.payroll.specialDeductions} onChange={/* 更新专项附加扣除。 */ event => patchPayroll({ specialDeductions: Number(event.target.value) })} /></label>
              <label className="salary-field"><span>其他扣除（元/月）</span><input type="number" min="0" step="0.01" value={draft.payroll.otherDeductions} onChange={/* 更新其他扣除。 */ event => patchPayroll({ otherDeductions: Number(event.target.value) })} /></label>
              {draft.payroll.city === "custom" && <>
                <label className="salary-field"><span>社保基数下限（元）</span><input type="number" min="0" step="0.01" value={draft.payroll.socialBaseMin} onChange={/* 更新社保基数下限。 */ event => patchPayroll({ socialBaseMin: Number(event.target.value) })} /></label>
                <label className="salary-field"><span>社保基数上限（元）</span><input type="number" min="0" step="0.01" value={draft.payroll.socialBaseMax} onChange={/* 更新社保基数上限。 */ event => patchPayroll({ socialBaseMax: Number(event.target.value) })} /></label>
                <label className="salary-field"><span>公积金基数下限（元）</span><input type="number" min="0" step="0.01" value={draft.payroll.housingFundBaseMin} onChange={/* 更新公积金基数下限。 */ event => patchPayroll({ housingFundBaseMin: Number(event.target.value) })} /></label>
                <label className="salary-field"><span>公积金基数上限（元）</span><input type="number" min="0" step="0.01" value={draft.payroll.housingFundBaseMax} onChange={/* 更新公积金基数上限。 */ event => patchPayroll({ housingFundBaseMax: Number(event.target.value) })} /></label>
              </>}
            </div>
            {draft.payroll.city === "shanghai" && <p className="salary-form-hint">上海预设：社保基数 7,384–36,921（2025），公积金基数 2,740–37,731（2026）。</p>}
            <p className="salary-form-hint">按当前配置估算，实际以公司工资条为准。</p>
          </>}
        </fieldset>}

        {error && <p className="salary-form-error" role="alert">{error}</p>}
        <div className="salary-drawer-actions">
          <button type="button" className="salary-secondary-button" disabled={saving} onClick={onClose}>取消</button>
          <button type="submit" className="primary-button" disabled={saving}>{saving ? "保存中…" : "保存设置"}</button>
        </div>
      </form>
    </aside>
  </div>;
}
