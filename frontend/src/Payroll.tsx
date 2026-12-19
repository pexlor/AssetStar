import { useState, useRef, useEffect, type ReactNode } from "react";
import { formatSalaryMoney as money, type SalaryCalendar, type PaySlip } from "./salary";
import type { IncomeInput, YearBonus } from "./income";
import { changeItem, minorInput, type Book } from "./accounts";
import { mutationHeaders } from "./mutations";

// Editor 统一处理工资编辑弹窗的焦点、提交与失败提示。
function Editor({
  title,
  submit,
  close,
  children,
  label = "保存",
}: {
  title: string;
  submit: () => Promise<void>;
  close: () => void;
  children: ReactNode;
  label?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      className="pay-editor"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setError("");
          try {
            await submit();
            close();
          } catch (err) {
            setError(err instanceof Error ? err.message : "保存失败，请重试");
            setBusy(false);
          }
        }}
      >
        <h3>{title}</h3>
        <div className="pay-scroll">
          <fieldset disabled={busy}>{children}</fieldset>
        </div>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" disabled={busy} onClick={close}>
            取消
          </button>
          <button disabled={busy} className="income-primary">
            {busy ? "保存中…" : label}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
type PlanProps = { calendar: SalaryCalendar; save: (input: IncomeInput) => Promise<void>; disabled: boolean };

// PaySettings 保留已有月薪作为首段工资，按所属年单独管理奖金。
export function PaySettings({ calendar, disabled, save }: PlanProps) {
  const { income, summary } = calendar;
  const [editor, open] = useState(""),
    [year, setYear] = useState(Number(summary.date.slice(0, 4)));
  const [base, setBase] = useState(""),
    [rows, update] = useState<{ month: string; value: string }[]>([]);
  const close = () => open("");
  return (
    <>
      <section className="income-row">
        <div>
          <h3>调薪历史</h3>
          <p>
            {income.rates?.length
              ? income.rates.length + " 次调整 · 最后一笔 " + income.rates.at(-1)?.month
              : "暂无调整"}
          </p>
        </div>
        <button
          disabled={disabled}
          onClick={() => {
            setBase(String(income.base_salary / 100));
            update((income.rates ?? []).map((r) => ({ month: r.month, value: String(r.salary / 100) })));
            open("rate");
          }}
        >
          管理调薪
        </button>
      </section>
      <section className="income-row">
        <div>
          <h3>年终奖年度计划</h3>
          {!income.bonuses?.length && <p>未单独设置</p>}
          {income.bonuses?.map((b) => (
            <p key={b.year}>
              {b.year} 年 ·{" "}
              {b.mode === "none"
                ? "不发放"
                : (b.mode === "months" ? b.months + " 个月月薪" : money(b.amount)) +
                  " · " +
                  b.parts.length +
                  " 期"}
            </p>
          ))}
        </div>
        <button disabled={disabled} onClick={() => open("bonus")}>
          按年设置
        </button>
      </section>
      {editor === "rate" && (
        <Editor
          title="调薪历史"
          close={close}
          submit={() =>
            save({
              version: income.version,
              baseSalary: minorInput(base),
              rates: rows
                .map((r) => ({ month: r.month, salary: minorInput(r.value) }))
                .sort((a, b) => a.month.localeCompare(b.month)),
            })
          }
        >
          <p>首次调薪前沿用初始月薪。调整从所选月份起生效，可补录或提前安排。已确认的工资单保持原值。</p>
          <label>
            初始税前月薪（元）
            <input
              required
              type="number"
              min="0"
              step=".01"
              value={base}
              onChange={(e) => setBase(e.target.value)}
            />
          </label>
          {rows.map((r, n) => (
            <div className="pay-fields" key={n}>
              <label>
                生效月份
                <input
                  required
                  type="month"
                  value={r.month}
                  onChange={(e) => update(rows.map((x) => (x === r ? { ...x, month: e.target.value } : x)))}
                />
              </label>
              <label>
                新月薪（元）
                <input
                  required
                  type="number"
                  min="0"
                  step=".01"
                  value={r.value}
                  onChange={(e) => update(rows.map((x) => (x === r ? { ...x, value: e.target.value } : x)))}
                />
              </label>
              <button type="button" onClick={() => update(rows.filter((x) => x !== r))}>
                移除
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => update([...rows, { month: summary.date.slice(0, 7), value: "" }])}
          >
            ＋ 添加调薪
          </button>
        </Editor>
      )}
      {editor === "bonus" && <BonusEditor key={year} {...{ calendar, year, setYear, close, save }} />}
    </>
  );
}

// BonusEditor 以当年十二月月薪为基准，按累计比例分摊预计净额。
function BonusEditor({
  calendar,
  year,
  setYear,
  close,
  save,
}: Omit<PlanProps, "disabled"> & { year: number; setYear: (y: number) => void; close: () => void }) {
  const { income, receipts } = calendar;
  const list = income.bonuses ?? [],
    old = list.find((b) => b.year === year);
  const [mode, choose] = useState<YearBonus["mode"] | "default">(old?.mode ?? "default");
  const [months, setMonths] = useState(String(old?.months || 1)),
    [value, setValue] = useState(old?.amount ? String(old.amount / 100) : "");
  const [parts, setParts] = useState(
    old?.parts?.length
      ? old.parts.map((p) => ({ date: p.date, ratio: String(p.share / 100) }))
      : [{ date: year + 1 + "-01-15", ratio: "100" }],
  );
  const base = income.rates?.filter((r) => r.month <= year + "-12").at(-1)?.salary ?? income.base_salary;
  const gross = mode === "months" ? Math.round(base * Number(months)) : Math.round(Number(value) * 100);
  const net = Math.round(gross * 0.9);
  const locked = Object.keys(receipts).some((k) => k.startsWith("bonus:" + year + ":"));
  const enabled = mode === "months" || mode === "fixed";
  // split 在增删分期时重新均分，尾差归最后一期。
  function split(next: typeof parts) {
    const unit = Math.floor(10000 / next.length);
    setParts(
      next.map((p, n) => ({ ...p, ratio: String((n === next.length - 1 ? 10000 - unit * n : unit) / 100) })),
    );
  }
  let total = 0;
  return (
    <Editor
      title="年终奖年度计划"
      close={close}
      label={locked ? "完成" : "保存该年度"}
      submit={async () => {
        if (locked) return;
        const bonuses = list.filter((b) => b.year !== year);
        if (mode !== "default")
          bonuses.push({
            year,
            mode,
            months: mode === "months" ? Number(months) : 0,
            amount: mode === "fixed" ? minorInput(value) : 0,
            parts: enabled ? parts.map((p) => ({ date: p.date, share: minorInput(p.ratio) })) : [],
          });
        await save({ version: income.version, bonuses: bonuses.sort((a, b) => a.year - b.year) });
      }}
    >
      <label>
        奖金所属年度
        <select value={year} onChange={(e) => setYear(Number(e.target.value))}>
          {Array.from({ length: 301 }, (_, i) => 1900 + i).map((y) => (
            <option key={y} value={y}>
              {y} 年{list.some((b) => b.year === y) ? " · 已设置" : ""}
            </option>
          ))}
        </select>
      </label>
      {!locked && <p>可按年停发、按月薪倍数计算或分期发放。</p>}
      {locked && <p>该年度已有到账或未发放记录，已锁定分期计划。</p>}
      <label>
        发放方式
        <select disabled={locked} value={mode} onChange={(e) => choose(e.target.value as typeof mode)}>
          <option value="default">沿用常规年终奖</option>
          <option value="none">不发放</option>
          <option value="months">按月薪倍数</option>
          <option value="fixed">固定金额</option>
        </select>
      </label>
      {mode === "default" && (
        <p>
          {income.annual_bonus
            ? "常规全年税前 " + money(income.annual_bonus) + "，按在职天数折算。"
            : "未设置常规奖金，本年度默认不发放。"}
        </p>
      )}
      {enabled && (
        <>
          {mode === "months" ? (
            <label>
              月薪倍数 · 12 月基本月薪 {money(base)}
              <input
                disabled={locked}
                required
                type="number"
                min=".01"
                max="120"
                step=".01"
                value={months}
                onChange={(e) => setMonths(e.target.value)}
              />
            </label>
          ) : (
            <label>
              税前总额（元）
              <input
                disabled={locked}
                required
                type="number"
                min=".01"
                step=".01"
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </label>
          )}
          <p>
            税前 {money(gross)} · 预计到手 {money(net)}（90%）
            <br />
            单独设置的年度不再按入职天数折算。增删分期会重新均分比例。
          </p>
          {parts.map((p, n) => {
            const prior = Math.round((net * total) / 10000);
            total += Math.round(Number(p.ratio) * 100);
            return (
              <div key={n}>
                <div className="pay-fields">
                  <label>
                    第 {n + 1} 期发放日
                    <input
                      disabled={locked}
                      required
                      type="date"
                      min={year + "-01-01"}
                      value={p.date}
                      onChange={(e) =>
                        setParts(parts.map((x) => (x === p ? { ...x, date: e.target.value } : x)))
                      }
                    />
                  </label>
                  <label>
                    占比（%）
                    <input
                      disabled={locked}
                      required
                      type="number"
                      min=".01"
                      max="100"
                      step=".01"
                      value={p.ratio}
                      onChange={(e) =>
                        setParts(parts.map((x) => (x === p ? { ...x, ratio: e.target.value } : x)))
                      }
                    />
                  </label>
                  {parts.length > 1 && (
                    <button disabled={locked} type="button" onClick={() => split(parts.filter((x) => x !== p))}>
                      移除
                    </button>
                  )}
                </div>
                <small>预计到手 {money(Math.round((net * total) / 10000) - prior)}</small>
              </div>
            );
          })}
          <div className="income-row">
            <span>合计 {total / 100}%</span>
            <button
              disabled={locked || parts.length >= 36}
              type="button"
              onClick={() => split([...parts, { date: "", ratio: "" }])}
            >
              ＋ 添加分期
            </button>
          </div>
        </>
      )}
    </Editor>
  );
}

// original 以发放币种展示工资单金额。
function original(slip: PaySlip, cents: number) {
  return (cents / 100).toLocaleString("zh-CN", { style: "currency", currency: slip.currency });
}
type SlipProps = {
  calendar: SalaryCalendar;
  disabled: boolean;
  selectMonth: (month: string) => void;
  refresh: () => void;
  onBook: (book: Book) => void;
  onUnauthorized: () => void;
};

// PaySlips 仅展示已到计划发放日的记录，工资按所属月归档，奖金和期权按发放月归档。
export function PaySlips(props: SlipProps) {
  const {
    calendar: { month, slips: annualSlips, receipts, summary },
    disabled,
    selectMonth,
  } = props;
  const [selected, select] = useState<PaySlip>();
  const [expanded, setExpanded] = useState<string>();
  const year = Number(month.slice(0, 4));
  const [status, setStatus] = useState(""),
    [kind, setKind] = useState("");
  const slips = annualSlips.filter((s) => s.date <= summary.date);
  // state 根据到账记录判断已到发放日的工资单状态。
  function state(s: PaySlip) {
    const r = receipts[s.key];
    return r?.unpaid ? "未发放" : r ? "已到账" : "待确认";
  }
  const filtered = slips.filter((s) => (!kind || s.kind === kind) && (!status || state(s) === status));
  return (
    <article className="salary-card slips">
      <div className="income-row">
        <h3>历史工资单</h3>
        <div>
          <button disabled={disabled || year <= 1900} onClick={() => selectMonth(year - 1 + month.slice(4))}>
            上一年
          </button>{" "}
          <b>{year} 年</b>{" "}
          <button disabled={disabled || year >= 2200} onClick={() => selectMonth(year + 1 + month.slice(4))}>
            下一年
          </button>{" "}
          {year !== Number(summary.date.slice(0, 4)) && (
            <button disabled={disabled} onClick={() => selectMonth(summary.date.slice(0, 7))}>
              今年
            </button>
          )}
        </div>
      </div>
      <div className="slip-filters">
        <select aria-label="到账状态" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">全部状态</option>
          {["待确认", "已到账", "未发放"].map((k) => (
            <option key={k} value={k}>
              {k} · {slips.filter((s) => state(s) === k).length}
            </option>
          ))}
        </select>
        <select aria-label="收入类型" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">全部类型</option>
          <option value="salary">工资</option>
          <option value="bonus">年终奖</option>
          <option value="option">期权变现</option>
        </select>
      </div>
      {!!slips.length && !filtered.length && <p>本年度没有符合条件的记录。</p>}
      {!slips.length && (
        <p>
          该年度暂无工资单。<a href="#income-settings">查看收入设置</a>
        </p>
      )}
      {filtered.map((s) => {
        const r = receipts[s.key],
          p = s.payout,
          t = s.payroll;
        return (
          <section key={s.key}>
            <div className="slip-line">
              <div>
                <b>
                  {s.name}
                  {s.kind === "option" ? " · 期权变现" : ""}
                </b>
                <small>
                  计划发放 {s.date} · {p && !t ? "税前" : "预计到手"} {original(s, s.amount)}
                </small>
              </div>
              <div className="slip-actions">
                {r && !r.unpaid ? <b>已到账 {original(s, r.actual)}</b> : <small>{state(s)}</small>}
                {(p || (r && !r.unpaid)) && (
                  <button
                    type="button"
                    aria-expanded={expanded === s.key}
                    onClick={() => setExpanded(expanded === s.key ? undefined : s.key)}
                  >
                    {expanded === s.key ? "收起" : "详情"}
                  </button>
                )}
                <button disabled={disabled} onClick={() => select(s)}>
                  {r && !r.unpaid ? "修改到账" : "确认到账"}
                </button>
              </div>
            </div>
            {expanded === s.key && (
              <dl className="salary-breakdown-list slip-detail">
                {r && !r.unpaid && (
                  <>
                    {(!p || t) && (
                      <div>
                        <dt>与预计相差</dt>
                        <dd>{r.actual > s.amount ? "+" : ""}{original(s, r.actual - s.amount)}</dd>
                      </div>
                    )}
                    <div>
                      <dt>到账日期</dt>
                      <dd>{r.received}</dd>
                    </div>
                    <div>
                      <dt>关联资产</dt>
                      <dd>{r.target ? r.target + (r.credit ? " · 已增加余额" : " · 仅关联") : "未关联资产"}</dd>
                    </div>
                  </>
                )}
                {p && (
                  <>
                    <div>
                      <dt>基本月薪</dt>
                      <dd>{money(p.base)}</dd>
                    </div>
                    <div>
                      <dt>加班收入</dt>
                      <dd>+ {money(p.overtime)}</dd>
                    </div>
                    <div>
                      <dt>未出勤扣款</dt>
                      <dd>− {money(p.leave_deduction)}</dd>
                    </div>
                    <div>
                      <dt>应发工资</dt>
                      <dd>{money(p.total)}</dd>
                    </div>
                    {t && (
                      <>
                        <div>
                          <dt>个人社保</dt>
                          <dd>− {money(t.social_insurance)}</dd>
                        </div>
                        <div>
                          <dt>个人公积金</dt>
                          <dd>− {money(t.housing_fund)}</dd>
                        </div>
                        <div>
                          <dt>个人所得税</dt>
                          <dd>− {money(t.income_tax)}</dd>
                        </div>
                        <div>
                          <dt>预计到手</dt>
                          <dd>{money(t.net_pay)}</dd>
                        </div>
                      </>
                    )}
                  </>
                )}
              </dl>
            )}
          </section>
        );
      })}
      {selected && <ReceiptEditor {...props} slip={selected} close={() => select(undefined)} />}
    </article>
  );
}

// ReceiptEditor 默认只记录实际到账，只有用户明确选择入账才增加存款。
function ReceiptEditor({
  slip,
  calendar,
  onBook,
  refresh,
  close,
  onUnauthorized,
}: SlipProps & { slip: PaySlip; close: () => void }) {
  const today = calendar.summary.date;
  const prior = calendar.receipts[slip.key];
  const editing = prior && !prior.unpaid;
  const [unpaid, mark] = useState(false);
  const [date, setDate] = useState(prior?.received || (slip.date > today ? today : slip.date));
  const [actual, setActual] = useState(
    editing ? String(prior.actual / 100) : slip.payout && !slip.payroll ? "" : String(slip.amount / 100),
  );
  const [book, setBook] = useState<Book>(),
    [failed, fail] = useState(false);
  const [id, pick] = useState(prior?.credit ? String(prior.asset_id) : ""),
    [credit, setCredit] = useState(!!prior?.credit);
  // readBook 读取资产、归属和观测版本，防止提交时覆盖较新的余额。
  async function readBook(signal?: AbortSignal): Promise<Book> {
    const res = await fetch("/api/accounts", { signal });
    if (res.status === 401) onUnauthorized();
    if (!res.ok) throw new Error("无法加载资产");
    return res.json();
  }
  useEffect(() => {
    const c = new AbortController();
    readBook(c.signal)
      .then(setBook)
      .catch(() => {
        if (!c.signal.aborted) fail(true);
      });
    return () => c.abort();
  }, []);
  const eligible =
    book?.assets.filter(
      (a) => a.category === "deposit" && a.quantity == null && a.currency === slip.currency,
    ) ?? [];
  const target = eligible.find((a) => String(a.id) === id);
  return (
    <Editor
      title={editing ? "修改到账" : "确认到账"}
      label={
        unpaid
          ? "标记未发放"
          : editing
            ? credit
              ? "保存并调整余额"
              : "保存修改"
            : credit
              ? "确认并增加余额"
              : "确认到账"
      }
      close={close}
      submit={async () => {
        if (!unpaid && credit && !target) throw new Error("请先核对原收款存款，加载完成后再提交");
        const res = await fetch("/api/income/receipts", {
          method: "POST",
          headers: mutationHeaders(),
          body: JSON.stringify({
            version: calendar.income.version,
            month: slip.month,
            key: slip.key,
            expected: slip.amount,
            revision: prior?.revision,
            unpaid,
            actual: unpaid ? 0 : minorInput(actual),
            received: unpaid ? "" : date,
            credit: !unpaid && credit,
            asset: !unpaid && target ? changeItem(target) : undefined,
          }),
        });
        if (res.status === 401) {
          onUnauthorized();
          return;
        }
        if (!res.ok) throw new Error((await res.json()).error || "请刷新后核对到账记录");
        refresh();
        if (!unpaid && credit)
          readBook()
            .then(onBook)
            .catch(() => window.location.reload());
      }}
    >
      <p>
        {slip.name} · {slip.payout && !slip.payroll ? "税前" : "预计到手"} {original(slip, slip.amount)}
      </p>
      {!prior && (
        <button type="button" onClick={() => mark(!unpaid)}>
          {unpaid ? "返回确认到账" : "这笔收入未发放"}
        </button>
      )}
      {unpaid ? (
        <p>标记后将从累计和待确认中移除，不会修改资产。之后仍可确认到账。</p>
      ) : (
        <>
          <label>
            实际到账金额（{slip.currency}）
            <input
              type="number"
              required
              min=".01"
              step=".01"
              value={actual}
              onChange={(e) => setActual(e.target.value)}
            />
          </label>
          <label>
            实际到账日期
            <input
              type="date"
              required
              min={slip.payout ? slip.month + "-01" : undefined}
              max={today}
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
          {editing ? (
            <p>
              {prior.target || "未关联存款"} ·{" "}
              {credit ? "保留原存款，仅调整差额" : "保留原关联方式，不变更余额"}
            </p>
          ) : (
            <>
              <label>
                收款账户与存款
                <select
                  value={id}
                  onChange={(e) => {
                    pick(e.target.value);
                    setCredit(false);
                  }}
                >
                  <option value="">仅确认，不关联资产</option>
                  {eligible.map((a) => (
                    <option key={a.id} value={a.id}>
                      {book?.accounts.find((x) => x.id === a.account_id)?.name ?? "待分配"} · {a.name} ·{" "}
                      {original(slip, a.amount)}
                    </option>
                  ))}
                </select>
              </label>
              {!eligible.length && (
                <p>
                  {failed
                    ? "加载资产失败，请重新打开。"
                    : book
                      ? "暂无同币种存款，可先在资产页添加。"
                      : "正在加载资产…"}
                </p>
              )}
            </>
          )}
          {editing && credit && !target && <p>请核对原存款是否仍可用，无法加载时不能更正。</p>}
          {target && (
            <>
              {!editing && (
                <label>
                  余额处理
                  <select
                    value={credit ? "credit" : "link"}
                    onChange={(e) => setCredit(e.target.value === "credit")}
                  >
                    <option value="link">仅关联，余额已包含这笔收入</option>
                    <option value="credit">增加存款余额</option>
                  </select>
                </label>
              )}
              {credit && (
                <p>
                  当前余额 {original(slip, target.amount)} →{" "}
                  {original(slip, target.amount + Math.round(Number(actual) * 100) - (prior?.actual ?? 0))}
                  。将更新今天的余额。
                </p>
              )}
            </>
          )}
        </>
      )}
    </Editor>
  );
}

// LifetimeCard 汇总实际到账、已到期预估与本月实时收入，明细和卡片共用同一组金额。
export function LifetimeCard({
  calendar,
  liveDelta,
  openBasic,
}: {
  calendar: SalaryCalendar;
  liveDelta: number;
  openBasic: () => void;
}) {
  const [open, show] = useState(false),
    [kind, filter] = useState("");
  const { settings, summary, lifetime } = calendar;
  const names = { salary: "工资", bonus: "年终奖", option: "期权变现" };
  const labels = { paid: "已到账", pending: "预估", current: "本月已赚" };
  const totals = { paid: 0, pending: 0, current: 0, salary: 0, bonus: 0, option: 0 };
  let missing = 0;
  // 实时增量仅适用于尚未确认的本月工资。
  const rows = lifetime.map((item) => {
    if (item.cny == null) {
      missing++;
      return item;
    }
    const cny = item.cny + (item.status === "current" ? liveDelta : 0);
    totals[item.status] += cny;
    totals[item.kind] += cny;
    return { ...item, cny };
  });
  const estimate = totals.pending + totals.current,
    total = totals.paid + estimate;
  const gross = rows.some((row) => row.gross);
  return (
    <article className="salary-card salary-cumulative-card">
      <span className="card-kicker">入职累计</span>
      <h3>入职以来累计收入</h3>
      {settings.start_date ? (
        <>
          <strong className="salary-cumulative-amount">{money(total)}</strong>
          <p className="salary-cumulative-days">
            {settings.start_date} 入职 · 已入职 {summary.days_since_start} 天
          </p>
          <div className="lifetime-row">
            <span>已确认到账</span>
            <b>{money(totals.paid)}</b>
          </div>
          <div className="lifetime-row">
            <span>{gross ? "预估含税前工资" : "预估到手"}</span>
            <b>{money(estimate)}</b>
          </div>
          {missing > 0 && <p className="salary-card-note">{missing} 笔缺少当日汇率，暂未计入</p>}
          <button type="button" className="slip-link" onClick={() => show(true)}>
            查看收入明细 →
          </button>
        </>
      ) : (
        <>
          <p className="salary-empty">设置入职日期后可查看累计工资、奖金与期权变现。</p>
          <button type="button" className="salary-text-button" onClick={openBasic}>
            去设置入职日期
          </button>
        </>
      )}
      {open && (
        <Editor
          title="入职累计收入"
          label="查看工资单"
          close={() => show(false)}
          submit={async () => {
            window.location.hash = "#payslips";
          }}
        >
          <strong className="salary-cumulative-amount">{money(total)}</strong>
          <div>
            <div className="lifetime-row">
              <span>已确认到账{total > 0 ? " · " + ((100 * totals.paid) / total).toFixed(1) + "%" : ""}</span>
              <b>{money(totals.paid)}</b>
            </div>
            {total > 0 && <progress aria-label="已确认金额占比" max={total} value={totals.paid} />}
            <div className="lifetime-row">
              <span>待确认预估</span>
              <b>{money(totals.pending)}</b>
            </div>
            <div className="lifetime-row">
              <span>本月实时预估</span>
              <b>{money(totals.current)}</b>
            </div>
          </div>
          {gross && <p>未开启税后估算，未确认工资按税前计算。切换概览税前或税后不影响此处合计。</p>}
          {missing > 0 && <p>{missing} 笔外币收入缺少当日汇率，暂未计入人民币合计。</p>}
          <div className="lifetime-types">
            {(["salary", "bonus", "option"] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kind === k}
                onClick={() => filter(kind === k ? "" : k)}
              >
                {names[k]}
                <b>{money(totals[k])}</b>
              </button>
            ))}
          </div>
          <button type="button" onClick={() => filter("")}>
            全部收入 · {rows.length} 笔
          </button>
          {kind && !rows.some((x) => x.kind === kind) && <p>暂无此类收入。</p>}
          {rows
            .filter((x) => !kind || kind === x.kind)
            .sort((a, b) => b.date.localeCompare(a.date))
            .map((x) => (
              <div className="lifetime-item" key={x.key}>
                <div>
                  {x.name}
                  <small>
                    {x.date} · {labels[x.status]}
                    {x.gross ? " · 税前" : ""}
                  </small>
                </div>
                <div>
                  {x.cny == null ? "缺少当日汇率" : money(x.cny)}
                  {x.currency !== "CNY" && (
                    <small>
                      {x.currency} {(x.amount / 100).toFixed(2)}
                    </small>
                  )}
                </div>
              </div>
            ))}
        </Editor>
      )}
    </article>
  );
}
