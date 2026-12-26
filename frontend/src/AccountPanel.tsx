import { useState, useEffect, useRef } from "react";
import type { FormEvent } from "react";
import { groupAccounts, changeItem, minorInput } from "./accounts";
import type { Account, Entry, Book, Change } from "./accounts";
import { mutationHeaders } from "./mutations";
import "./accounts.css";

const kinds: Record<string, string> = {
  bank: "银行",
  broker: "证券",
  wallet: "支付",
  other: "其他",
  unassigned: "原账本",
};
const actions: Record<string, string> = {
  create: "新建账户",
  edit: "编辑账户",
  archive: "归档账户",
  assign: "调整归属",
  repayment: "登记还款",
  receipt: "收入到账",
  balance: "余额校正",
  pending: "暂存差异",
  confirm: "确认原值",
  asset_create: "新增资产",
  asset_edit: "修改资产",
  asset_archive: "归档资产",
};
// money 统一显示原币最小单位和折算后的人民币。
function money(n: number, c = "CNY") {
  return (n / 100).toLocaleString("zh-CN", {
    style: "currency",
    currency: c,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}
// signedMoney 将负债金额按负值展示，数据库与核对接口仍保持正数。
function signedMoney(amount: number, category: string, currency = "CNY") {
  return money(category === "liability" ? -amount : amount, currency);
}
// changeActionLabel 根据记录类别区分资产与负债的变更名称。
function changeActionLabel(change: Change) {
  const items = [...(change.before ?? []), ...(change.after ?? [])];
  const liabilityOnly = items.length > 0 && items.every(/* 判断本次变更是否全部为负债。 */ (x) => x.category === "liability");
  if (change.kind === "asset_create") return liabilityOnly ? "新增负债" : "新增资产";
  if (change.kind === "asset_edit") return liabilityOnly ? "修改负债" : "修改资产";
  if (change.kind === "asset_archive") return liabilityOnly ? "归档负债" : "归档资产";
  return actions[change.kind] ?? change.kind;
}
// changeTitle 组合撤销前缀与资产或负债的变更名称。
function changeTitle(change: Change) {
  return (change.undo_of ? "撤销 · " : "") + changeActionLabel(change);
}
// itemSummary 统计账户内的资产与负债数量，供账户列表摘要使用。
function itemSummary(items: Entry[]) {
  const liabilities = items.filter(/* 统计负债记录。 */ (x) => x.category === "liability").length;
  const assets = items.length - liabilities;
  return `${assets} 项资产${liabilities ? ` · ${liabilities} 项负债` : ""}`;
}
// date 将数据库 UTC 日期转换为上海日期。
function date(s: string) {
  return s
    ? new Date(s.replace(" ", "T") + "Z").toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "未确认";
}
// message 将网络故障和业务错误显示在操作区域。
function message(err: unknown) {
  return err instanceof Error ? err.message : "无法读取账户数据";
}
// request 所有账户请求使用既有会话及错误格式。
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "请求失败，请刷新");
  return data;
}
// AccountPicker 在原有新增资产表单内选择归属，允许保留待分配状态。
export function AccountPicker({ initial }: { initial: number }) {
  const [list, setList] = useState<Account[] | null>(null);
  const [error, setError] = useState("");
  useEffect(
    /* 表单销毁后不回填账户。 */ () => {
      const ctrl = new AbortController();
      request<Book>("/api/accounts", { signal: ctrl.signal })
        .then(
          /* 归档账户不可选。 */ (b) => setList(b.accounts.filter(/* 排除历史账户。 */ (a) => !a.archive)),
        )
        .catch(
          /* 允许用户知道加载失败。 */ (e) => {
            if (!ctrl.signal.aborted) setError(message(e));
          },
        );
      return /* 取消本次读取。 */ () => ctrl.abort();
    },
    [],
  );
  return (
    <label>
      <span>所属账户</span>
      <select name="account_id" required key={list ? "ready" : "loading"} defaultValue={list ? initial : ""}>
        {!list ? (
          <option value="">{error || "正在读取账户…"}</option>
        ) : (
          <>
            <option value="0">待分配</option>
            {list.map(
              /* 列出可选的本人账户。 */ (a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ),
            )}
          </>
        )}
      </select>
    </label>
  );
}

// ChangeDetail 将同批变更的前后值并排展示，账户名通过稳定编号解析。
function ChangeDetail({ change: c, accounts }: { change: Change; accounts: Account[] }) {
  // accountName 已归档的名称也可追溯。
  const accountName = (id: number) =>
    accounts.find(/* 按编号对应历史账户。 */ (a) => a.id === id)?.name ?? "待分配";
  return (
    <div className="ab-detail">
      {c.kind==="repayment" && c.before?.[0] && <span>{c.before.length===1?"账本外付款":"存款付款"} · 利息 {money(c.interest??0,c.before[0].currency)}</span>}
      {c.receipt?.unpaid && <span>{c.receipt.slip.name} · 未发放</span>}
      {c.receipt && !c.receipt.unpaid && <span>{c.receipt.slip.name} · {c.receipt.received} · {money(c.receipt.actual,c.receipt.slip.currency)} · {c.receipt.target} {c.receipt.credit?"已入账":"仅确认"}</span>}
      {c.account && (
        <span>
          {c.old && c.old.name !== c.account.name ? c.old.name + " → " : ""}
          {c.account.name} · {kinds[c.account.kind]} {c.account.institution}{" "}
          {c.account.archive ? "（已归档）" : ""}
        </span>
      )}
      {c.after?.map(
        /* 逐行对照归属、数量与实际余额。 */ (x, i) => {
          const prev = c.before?.[i];
          const amount = x.archived_at ? 0 : c.kind === "pending" && !c.undo_of ? x.observation.amount : x.amount;
          const previousAmount = prev && !prev.archived_at ? (prev.category === "liability" ? -prev.amount : prev.amount) : 0;
          const currentAmount = x.category === "liability" ? -amount : amount;
          const netChange = prev && prev.currency === x.currency && currentAmount !== previousAmount ? currentAmount - previousAmount : null;
          return (
            <div key={x.id}>
              {x.name} ·{" "}
              {c.kind === "assign" && prev ? (
                accountName(prev.account_id) + " → " + accountName(x.account_id)
              ) : (
                <>
                  {prev && (
                    <>
                      {prev.quantity != null && prev.quantity !== x.quantity
                        ? prev.quantity + (prev.category === "stock" ? " 股 · " : " 份 · ")
                        : ""}
                      {money(previousAmount, prev.currency)} →{" "}
                    </>
                  )}
                  {x.quantity != null ? x.quantity + (x.category === "stock" ? " 股 · " : " 份 · ") : ""}
                  {money(currentAmount, x.currency)}{x.archived_at && "（已归档）"}
                  {prev && prev.due_date !== x.due_date && <small> · 日期 {prev.due_date || "未设"} → {x.due_date || "未设"}</small>}
                  {netChange !== null && (
                    <>
                      （{netChange > 0 ? "+" : ""}
                      {money(netChange, x.currency)}）
                    </>
                  )}
                </>
              )}
            </div>
          );
        },
      )}
      {c.impact &&
        (c.impact.complete ? (
          <div className="ab-delta">
            {Object.entries(c.impact.accounts).map(
              /* 展示各账户的人民币变化。 */ ([id, value]) => (
                <div key={id}>
                  {accountName(Number(id))}{" "}
                  <b className={value < 0 ? "negative" : ""}>
                    {value > 0 ? "+" : ""}
                    {money(value)}
                  </b>
                </div>
              ),
            )}
            <div>
              净资产变化{" "}
              <b className={c.impact.delta < 0 ? "negative" : ""}>
                {c.impact.delta > 0 ? "+" : ""}
                {money(c.impact.delta)}
              </b>
            </div>
          </div>
        ) : (
          <p>缺少汇率，暂时无法计算人民币差额。</p>
        ))}
    </div>
  );
}

// Props 提供复用原资产表单的入口和提交后数据同步回调。
type Props = {
  assetsKey: string;
  onEdit: (x: Entry) => void;
  onAdd: (id: number) => void;
  onUpdate: (b: Book) => void;
};
// Preview 保留已预览的原请求，避免确认时悄悄替换版本。
type Preview = { path: string; init: RequestInit; change: Change };
// Day 表示单个账户当日按人民币计的历史余额。
type Day = { date: string; total_cny: number };

// Accounts 处理账户浏览、批量归属、手工核对、变更追踪与账户日历史。
export function Accounts({ assetsKey, onEdit, onAdd, onUpdate }: Props) {
  const [book, setBook] = useState<Book>();
  const [detail, setDetail] = useState(false);
  const [id, setID] = useState<number | null>(null);
  const [edit, setEdit] = useState<Account | null>();
  const [adjusting, setAdjusting] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const [targetID, setTargetID] = useState("");
  const [check, setCheck] = useState<Entry>();
  const [tab, setTab] = useState("账户明细");
  const [history, setHistory] = useState<Day[]>([]);
  const [changes, setChanges] = useState<Change[]>([]);
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [rev, setRev] = useState(0);
  const generation = useRef(0);
  const groups = book ? groupAccounts(book.accounts, book.assets) : [];
  const current = groups.find(/* 定位选中账户。 */ (g) => g.id === id) ?? groups[0];
  const pending = book?.assets.filter(/* 暂存不改写余额。 */ (x) => x.observation.source === "pending") ?? [];
  // clear 切换账户、取消调整或保存成功时退出编辑并清空分配草稿。
  function clear() {
    setAdjusting(false);
    setTargetID("");
    setPreview(undefined);
    setEdit(undefined);
    setCheck(undefined);
    setSelected([]);
    setError("");
    setNotice("");
  }
  // open 切换账户并返回明细。
  function open(next: number) {
    clear();
    setDetail(true);
    setID(next);
    setTab("账户明细");
  }
  useEffect(
    /* 归属变化和原账本修改都会重新核对后台状态。 */ () => {
      const seq = ++generation.current;
      const ctrl = new AbortController();
      request<Book>("/api/accounts", { signal: ctrl.signal })
        .then(
          /* 只应用最新请求。 */ (b) => {
            if (seq === generation.current) setBook(b);
          },
        )
        .catch(
          /* 取消时不报错。 */ (e) => {
            if (!ctrl.signal.aborted) setError(message(e));
          },
        );
      return /* 取消本次读取。 */ () => ctrl.abort();
    },
    [assetsKey, rev],
  );
  useEffect(
    /* 按需加载账户历史或全局变更，切换时不复用旧账户结果。 */ () => {
      const ctrl = new AbortController();
      setHistory([]);
      setChanges([]);
      // fail 忽略已经离开的视图。
      const fail = (e: unknown) => {
        if (!ctrl.signal.aborted) setError(message(e));
      };
      if (tab === "账户历史" && current)
        request<{ days: Day[] }>("/api/accounts/history?account_id=" + current.id, { signal: ctrl.signal })
          .then(/* 记录所选账户最近一年。 */ (x) => setHistory(x.days))
          .catch(fail);
      if (tab === "变更记录")
        request<{ changes: Change[] }>("/api/asset-changes", { signal: ctrl.signal })
          .then(/* 打开时总是从最新批次开始。 */ (x) => setChanges(x.changes))
          .catch(fail);
      return /* 取消本次读取。 */ () => ctrl.abort();
    },
    [tab, current?.id, rev, assetsKey],
  );
  // run 所有写入先预览，确认时复用相同请求体与编号，失败允许重试。
  async function run(path: string, init: RequestInit, confirm = false) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const change = await request<Change>(path + (confirm ? "" : "?dryRun=true"), init);
      if (!confirm) {
        setPreview({ path, init, change });
        return;
      }
      clear();
      setNotice("已保存 · " + changeTitle(change));
      if (change.account) {
        setDetail(!change.account.archive);
        setID(change.account.archive ? null : change.account.id);
      }
      if (change.kind === "assign" && change.after?.length) {
        setID(change.after[0].account_id);
        setDetail(true);
      }
      const seq = ++generation.current;
      try {
        const fresh = await request<Book>("/api/accounts");
        if (seq === generation.current) {
          setBook(fresh);
          onUpdate(fresh);
        }
      } catch {
        setError("已保存，读取最新账本失败，请刷新页面");
      }
      setRev(/* 重新加载视图。 */ (n) => n + 1);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  // stage 建立独立的幂等请求。
  function stage(path: string, data: unknown, method = "POST") {
    void run(path, { method, headers: mutationHeaders(), body: JSON.stringify(data) });
  }
  // save 编辑和归档均提交当前账户版本。
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    stage(
      "/api/accounts" + (edit ? "/" + edit.id : ""),
      {
        version: edit?.version,
        name: form.get("name"),
        kind: form.get("kind"),
        institution: edit?.institution ?? "",
      },
      edit ? "PATCH" : "POST",
    );
  }
  // move 仅预览本组勾选的资产，排除空目标和来源账户。
  function move(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const target = groups.find(/* 编号 0 代表待分配。 */ (g) => String(g.id) === targetID);
    const items = current.items.filter(/* 排除其他账户。 */ (x) => selected.includes(x.id));
    if (target && target.id !== current.id && items.length)
      stage("/api/asset-changes", {
        kind: "assign",
        account_id: target.id,
        account_version: target.version,
        items: items.map(changeItem),
      });
  }
  // reconcile 核对现金资产可暂存差异，持仓改动复用原表单。
  function reconcile(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!check) return;
    try {
      const form = new FormData(e.currentTarget);
      const amount = form.has("amount") ? minorInput(String(form.get("amount"))) : undefined;
      const kind =
        amount === undefined || amount === check.amount
          ? "confirm"
          : (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "pending"
            ? "pending"
            : "balance";
      stage("/api/asset-changes", {
        kind,
        items: [{ ...changeItem(check), amount: kind === "confirm" ? undefined : amount }],
      });
    } catch (e) {
      setError(message(e));
    }
  }
  // more 采用游标继续读取，期间禁止重复加载。
  async function more() {
    setBusy(true);
    try {
      const data = await request<{ changes: Change[] }>("/api/asset-changes?before=" + changes.at(-1)?.id);
      setChanges([...changes, ...data.changes]);
      if (data.changes.length < 30) setNotice("已到最早记录");
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  if (!book)
    return (
      <div className="ab">
        {error ? (
          <button onClick={/* 失败后重试。 */ () => setRev(/* 重新加载视图。 */ (n) => n + 1)}>
            {error} · 重试
          </button>
        ) : (
          "正在读取账户…"
        )}
      </div>
    );
  const active = groups.filter(/* 待分配不计入账户数。 */ (g) => g.id);
  const unassigned = groups[groups.length - 1];
  const canAssign = current.items.length > 0 && active.length > 0;
  const showSelection = canAssign && (current.id === 0 || adjusting);
  const cash = check && check.quantity == null && check.category !== "fixed";
  return (
    <div className="ab">
      <div><div className="ab-tools">
          <button disabled={busy} onClick={/* 查看待分配资产。 */ () => open(0)}>
            {unassigned.items.length} 待分配
          </button>
          <button
            disabled={busy}
            onClick={
              /* 打开核对清单。 */ () => {
                clear();
                setTab("待核对");
              }
            }
          >
            {pending.length} 待核对
          </button>
        </div>
      </div>
      <div className="ab-tools ab-tabs">
        {["账户明细", "待核对", "账户历史", "变更记录"].map(
          /* 渲染账户内视图。 */ (label) => (
            <button
              disabled={busy}
              key={label}
              aria-pressed={tab === label}
              onClick={
                /* 切换当前视图。 */ () => {
                  clear();
                  setTab(label);
                }
              }
            >
              {label}
            </button>
          ),
        )}
        <button
          disabled={busy}
          className="ab-new"
          onClick={
            /* 打开新建表单。 */ () => {
              clear();
              setEdit(null);
            }
          }
        >
          ＋ 新建账户
        </button>
      </div>
      {error && (
        <div role="alert">
          {error}{" "}
          <button
            onClick={
              /* 清除过期预览并刷新。 */ () => {
                clear();
                setRev(/* 重新加载视图。 */ (n) => n + 1);
              }
            }
          >
            刷新
          </button>
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      <fieldset disabled={busy}>
        {preview && (
          <div className="ab-box ab-review">
            <h3>
              {changeTitle(preview.change)}
            </h3>
            <ChangeDetail change={preview.change} accounts={book.accounts} />
            <p>
              {preview.change.kind === "assign"
                ? "仅调整归属，净资产保持不变。"
                : preview.change.kind === "pending"
                  ? "仅保存核对记录，账面余额保持不变。"
                  : preview.change.kind === "balance"
                    ? "差额将校正账面余额，不计为收入或收益。"
                    : "确认后将保留变更记录。"}
            </p>
            <div className="ab-tools">
              <button
                className="ab-primary"
                onClick={/* 按原请求提交。 */ () => run(preview.path, preview.init, true)}
              >
                确认{preview.change.undo_of ? "撤销" : "保存"}
              </button>
              <button
                onClick={
                  /* 保留表单返回修改。 */ () => {
                    setPreview(undefined);
                    setError("");
                  }
                }
              >
                返回
              </button>
            </div>
          </div>
        )}
        <div hidden={Boolean(preview)}>
          {edit !== undefined ? (
            <form className="ab-box ab-review" onSubmit={save}>
              <h3>{edit ? "编辑" : "新建"}账户</h3>
              <div className="ab-fields">
                <label>
                  账户名称
                  <input
                    name="name"
                    required
                    maxLength={60}
                    defaultValue={edit?.name}
                    placeholder="例如 工资卡"
                  />
                </label>
                <label>
                  类型
                  <select name="kind" defaultValue={edit?.kind}>
                    {Object.entries(kinds)
                      .filter(/* 排除系统视图。 */ ([key]) => key !== "unassigned")
                      .map(
                        /* 列出可用账户类型。 */ ([key, label]) => (
                          <option value={key} key={key}>
                            {label}
                          </option>
                        ),
                      )}
                  </select>
                </label>

              </div>
              <div className="ab-tools">
                <button className="ab-primary">预览账户</button>
                <button type="button" onClick={clear}>
                  取消
                </button>
                {edit && current.items.length === 0 && (
                  <button
                    type="button"
                    onClick={
                      /* 预览归档。 */ () =>
                        stage("/api/accounts/" + edit.id, { version: edit.version, archive: true }, "PATCH")
                    }
                  >
                    归档空账户
                  </button>
                )}
              </div>
            </form>
          ) : check ? (
            <form className="ab-box ab-review" onSubmit={reconcile}>
              <h3>核对 · {check.name}</h3>
              <p>
                账面 {signedMoney(check.amount, check.category, check.currency)}{" "}
                {check.quantity != null ? " · 持有 " + check.quantity : ""}
              </p>
              {cash && (
                <label>
                  {check.category === "liability" ? "实际负债余额" : "实际余额"}（{check.currency}）
                  <input
                    name="amount"
                    type="text"
                    inputMode="decimal"
                    required
                    defaultValue={(
                      (check.observation.source === "pending" && check.observation.currency === check.currency
                        ? check.observation.amount
                        : check.amount) / 100
                    ).toFixed(2)}
                  />
                  {check.category === "liability" && <small>按正数填写，保存后自动从净资产扣除</small>}
                </label>
              )}
              <div className="ab-tools">
                <button className="ab-primary">{cash ? "预览差异" : "确认原值"}</button>
                {cash ? (
                  <button value="pending">暂存差异</button>
                ) : (
                  <button
                    type="button"
                    onClick={
                      /* 打开持仓编辑器。 */ () => {
                        clear();
                        onEdit(check);
                      }
                    }
                  >
                    {check.category === "liability" ? "修改负债" : "修改资产"}
                  </button>
                )}
                <button type="button" onClick={clear}>
                  取消
                </button>
              </div>
            </form>
          ) : tab === "变更记录" ? (
            <div>
              {changes.length === 0 && <p>暂无变更记录</p>}
              {changes.map(
                /* 最新一笔未撤销的操作可预览反向变更。 */ (c, i) => (
                  <div className="ab-line" key={c.id}>
                    <div>
                      <b>
                        {changeTitle(c)}
                      </b>
                      <small>{date(c.date)} · 手动操作</small>
                      <ChangeDetail change={c} accounts={book.accounts} />
                    </div>
                    {i === 0 && !c.undo_of && (
                      <button
                        onClick={/* 预览撤销。 */ () => stage("/api/asset-changes/" + c.id + "/undo", {})}
                      >
                        撤销
                      </button>
                    )}
                  </div>
                ),
              )}
              {changes.length > 0 && changes.length % 30 === 0 && notice !== "已到最早记录" && (
                <button onClick={more}>更早记录</button>
              )}
            </div>
          ) : tab === "待核对" ? (
            <div>
              {pending.length === 0 && <p>暂无待核对差异。可从账户明细选择资产或负债核对。</p>}
              {pending.map(
                /* 展示用户暂存的实际金额。 */ (x) => (
                  <div className="ab-line" key={x.id}>
                    <div>
                      <b>{x.name}</b>
                      <small>
                        {date(x.observation.date)} · 账面 {signedMoney(x.amount, x.category, x.currency)} · 暂存{" "}
                        {signedMoney(x.observation.amount, x.category, x.observation.currency)}
                      </small>
                    </div>
                    <button onClick={/* 核对当前明细。 */ () => setCheck(x)}>继续核对</button>
                  </div>
                ),
              )}
            </div>
          ) : (
            <div className={"ab-grid" + (detail ? " ab-focused" : "")}>
              <div className="ab-box ab-accounts">
                <div className="ab-line">
                  <b>账户列表</b>
                  <small>{active.length} 个账户</small>
                </div>
                {groups.map(
                  /* 显示各账户原币折算小计。 */ (g) => (
                    <button
                      className="ab-line ab-choice"
                      key={g.id}
                      aria-pressed={current.id === g.id}
                      onClick={
                        /* 选择账户并显示明细。 */ () => {
                          clear();
                          setID(g.id);
                          setDetail(true);
                        }
                      }
                    >
                      <span>
                        <b>{g.name}</b>
                        <small>
                          {kinds[g.kind]} · {itemSummary(g.items)}
                          {g.items.some(/* 标记未处理的差异。 */ (x) => x.observation.source === "pending")
                            ? " · 待核对"
                            : ""}
                        </small>
                      </span>
                      <b className={g.total < 0 ? "negative" : ""}>
                        {g.complete ? "" : "部分 "}
                        {money(g.total)}
                      </b>
                    </button>
                  ),
                )}
              </div>
              <div className="ab-box">
                <button
                  className="ab-back"
                  onClick={
                    /* 返回手机账户列表。 */ () => {
                      clear();
                      setDetail(false);
                    }
                  }
                >
                  ‹ 返回账户列表
                </button>
                <div className="ab-line">
                  <b>{current.name}</b>
                  <div className="ab-tools">
                    {tab === "账户明细" && (adjusting ? (
                      <button onClick={clear}>取消调整</button>
                    ) : (
                      <>
                        {current.id > 0 && (
                          <button onClick={/* 编辑账户资料。 */ () => setEdit(current)}>编辑账户</button>
                        )}
                        {current.id > 0 && canAssign && (
                          <button onClick={/* 主动调整时才显示已分配资产的勾选框。 */ () => {
                            clear();
                            setAdjusting(true);
                          }}>调整归属</button>
                        )}
                        <button onClick={/* 在当前账户新增资产。 */ () => onAdd(current.id)}>
                          ＋ 记录资产/负债
                        </button>
                      </>
                    ))}
                  </div>
                </div>
                {tab === "账户历史" ? (
                  <>
                    <p>最近 365 个有记录的日期 · 按当日归属汇总为净资产</p>
                    {!history.length && <p>暂无账户快照</p>}
                    {history.map(
                      /* 历史保持原日归属。 */ (d) => (
                        <div className="ab-line" key={d.date}>
                          {d.date}
                          <b>{money(d.total_cny)}</b>
                        </div>
                      ),
                    )}
                  </>
                ) : (
                  <>
                    {current.items.length === 0 && <p>{current.id === 0 ? "暂无待分配资产或负债。" : "暂无资产或负债，可记录新记录或从其他账户调整归属。"}</p>}
                    {current.items.length > 0 && !active.length && <p>新建账户后，即可为这些资产或负债分配账户。</p>}
                    {showSelection && (
                      <form onSubmit={move} className="ab-tools ab-move">
                        <label>
                          <input
                            type="checkbox"
                            checked={selected.length === current.items.length}
                            onChange={
                              /* 更新当前账户勾选项。 */ (e) =>
                                setSelected(
                                  e.target.checked ? current.items.map(/* 获取全部编号。 */ (x) => x.id) : [],
                                )
                            }
                          />
                          全选
                        </label>
                        <select aria-label="目标账户" required value={targetID} name="target"
                          onChange={/* 返回预览时保留目标，退出调整时重置。 */ (e) => setTargetID(e.target.value)}>
                          <option disabled value="">
                            选择归属账户
                          </option>
                          {groups
                            .filter(/* 不可分配给来源账户。 */ (g) => g.id !== current.id)
                            .map(
                              /* 显示目标账户。 */ (g) => (
                                <option value={g.id} key={g.id}>
                                  {g.id === 0 ? "移回待分配" : g.name}
                                </option>
                              ),
                            )}
                        </select>
                        <button className="ab-primary" disabled={!selected.length || !targetID}>
                          {adjusting ? "预览调整" : "预览分配"} {selected.length || ""}
                        </button>
                      </form>
                    )}
                    {current.items.map(
                      /* 展示持有数量和待核对提示。 */ (x) => (
                        <div className="ab-line" key={x.id}>
                          <div className="ab-asset">
                            <label>
                              {showSelection && (
                                <input
                                  type="checkbox"
                                  checked={selected.includes(x.id)}
                                  onChange={
                                    /* 更新当前账户勾选项。 */ (e) =>
                                      setSelected(
                                        e.target.checked
                                          ? [...selected, x.id]
                                          : selected.filter(/* 移除已取消的资产。 */ (i) => i !== x.id),
                                      )
                                  }
                                />
                              )}
                              <b>{x.name}</b>
                            </label>
                            {x.observation.source === "pending" && <small>差异待核对</small>}
                            {x.category === "liability" && <small>负债</small>}
                            {x.quantity != null && <small>持有 {x.quantity}</small>}
                          </div>
                          <div className="ab-value">
                            <b className={x.category === "liability" ? "negative" : ""}>{signedMoney(x.amount, x.category, x.currency)}</b>
                            {!adjusting && <div className="ab-tools">
                              <button onClick={/* 核对当前明细。 */ () => setCheck(x)}>核对</button>
                              <button onClick={/* 查看资产详情。 */ () => onEdit(x)}>详情</button>
                            </div>}
                          </div>
                        </div>
                      ),
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </fieldset>
    </div>
  );
}
