import { InfoHint } from "./MarketError";
import { useEffect, useState } from "react";
import type { Asset } from "./Dashboard";
import {
  balances,
  categories,
  parseInput,
  progress,
  type Plan,
} from "./freedom-math";
import { mutationHeaders } from "./mutations";
import "./freedom.css";

type Props = {
  assets: Asset[];
  rates: Partial<Record<Asset["currency"], number>>;
  meta: Record<Asset["category"], { name: string; color: string }>;
  money: (amount: number, digits?: number) => string;
  stale: boolean;
};

// fields 将后端的分和基点转换成可编辑文本。
function fields(p: Plan) {
  return {
    monthly: String(p.monthly / 100),
    essential: String(p.essential / 100),
    rate: String(p.rate / 100),
    invest: p.invest,
    liquid: p.liquid,
  };
}

// 读取与保存响应共用校验，避免缺失设置导致白屏或覆盖原值。
function checkPlan(plan: Plan) {
  if (
    !Array.isArray(plan?.invest) ||
    !Array.isArray(plan.liquid) ||
    ![plan.monthly, plan.essential, plan.rate, plan.version].every(Number.isFinite)
  ) throw Error();
  return plan;
}

// Freedom 按当前登录用户读取独立的财务自由设置。
export default function Freedom(props: Props) {
  const [initial, setInitial] = useState<Plan>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(
    /* 切换页面时取消尚未完成的读取。 */ () => {
      const controller = new AbortController();
      // load 加载失败时禁用编辑，避免误用示例覆盖已有配置。
      async function load() {
        try {
          const res = await fetch("/api/freedom", {
            signal: controller.signal,
          });
          if (!res.ok) throw Error();
          const plan = checkPlan(await res.json());
          if (!controller.signal.aborted) setInitial(plan);
        } catch {
          if (!controller.signal.aborted) setFailed(true);
        }
      }
      void load();
      return /* 卸载时结束请求。 */ () => controller.abort();
    },
    [attempt],
  );
  if (!initial)
    return (
      <p role="status">
        {failed ? (
          <>
            无法读取财务自由设置。
            <button
              className="secondary-button"
              onClick={
                /* 仅重试读取，不提交设置。 */ () => {
                  setFailed(false);
                  setAttempt(attempt + 1);
                }
              }
            >
              重新加载
            </button>
          </>
        ) : (
          "正在读取财务自由设置…"
        )}
      </p>
    );
  return <Editor {...props} initial={initial} />;
}

// Editor 分开管理试算与已保存的设置，所有结果使用当前持仓估值。
function Editor({
  assets,
  rates,
  meta,
  money,
  stale,
  initial,
}: Props & { initial: Plan }) {
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(fields(initial));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const plan = {
    ...draft,
    monthly: parseInput(draft.monthly, 1e10),
    essential: parseInput(draft.essential, 1e10),
    rate: parseInput(draft.rate, 10000),
    version: saved.version,
  };
  const invalid =
    !plan.monthly || !plan.essential
      ? "月支出须大于 0 且不超过 1 亿元，最多两位小数。"
      : plan.essential > plan.monthly
        ? "必要支出不能超过每月生活费。"
        : !plan.rate
          ? "年提取率请输入 0.01 至 100，最多两位小数。"
          : "";
  const dirty = JSON.stringify(fields(saved)) !== JSON.stringify(draft);
  const sums = balances(assets, rates);
  const { ratio, target, invested, gap, months, cash } = progress(plan, sums);
  const liability = sums.get("liability");
  // amount 保留未取得汇率的未知状态。
  const amount = (value: number | null) =>
    value === null ? "—" : money(value, value % 100 ? 2 : 0);
  // toggle 独立切换两种测算的计入范围。
  function toggle(scope: "invest" | "liquid", key: Asset["category"]) {
    const list = draft[scope];
    setDraft({
      ...draft,
      [scope]: list.includes(key)
        ? list.filter(/* 仅排除当前类别。 */ (c) => c !== key)
        : [...list, key],
    });
    setError("");
  }
  // save 显式提交情景，冲突时保留编辑内容。
  async function save() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/freedom", {
        method: "PUT",
        headers: mutationHeaders(),
        body: JSON.stringify(plan),
      });
      if (!res.ok) {
        setError(
          res.status === 409
            ? "其他页面已更新设置，请刷新后重新编辑。"
            : "保存失败，请重试。",
        );
        return;
      }
      const next = checkPlan(await res.json());
      setSaved(next);
      setDraft(fields(next));
    } catch {
      setError("保存失败，请检查网络后重试。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="fire" aria-label="财务自由进度">
      <article className="fire-main">
        <div className="fire-row">
          <span>财务自由进度<InfoHint label="目标金额计算说明" message="目标金额 = 每月生活费 × 12 ÷ 假设年提取率。提取率仅用于试算，无法保证资金持续可用。" /></span>
          <span>
            {dirty
              ? "试算中 · 未保存"
              : saved.version
                ? "已保存"
                : "示例预算 · 请按实际支出调整"}
          </span>
        </div>
        <strong aria-live="polite">
          {ratio === null
            ? "—"
            : ratio < 100 && ratio >= 99.995
              ? "< 100"
              : ratio.toFixed(2)}
          {ratio !== null && "%"}
        </strong>
        <div className="fire-track">
          <div style={{ width: Math.max(0, Math.min(100, ratio ?? 0)) + "%" }} />
        </div>
        <div className="fire-metrics">
          <div>
            计入目标的净资产<b>{amount(invested)}</b>
          </div>
          <div>
            目标金额<b>{amount(target)}</b>
          </div>
          <div>
            {gap === 0
              ? "已达到目标"
              : gap !== null && gap < 0
                ? "超出目标"
                : "距离目标"}
            <b>{amount(gap === null ? null : Math.abs(gap))}</b>
          </div>
        </div>
        <p>仅供试算，提取率不保证资金持续可用。</p>
      </article>
      <article className="fire-cash">
        <h2>如果今天停止工作</h2>
        <p>可动用净资产 {amount(cash)}</p>
        <strong>
          {months === null ? "—" : months.toLocaleString("zh-CN")}{" "}
          <small>个月</small>
        </strong>
        <p>
          按每月必要支出 {amount(plan.essential || null)}{" "}
          计算，不含后续收入、收益和通胀。
        </p>
        {[6, 12, 36].map(
          /* 分别对照半年、一年和三年的应急资金需求。 */ (n) => (
            <div className="fire-row" key={n}>
              <span>{n} 个月保障</span>
              <b>
                {cash === null || !plan.essential
                  ? "—"
                  : cash >= n * plan.essential
                    ? "已覆盖"
                    : "还差 " + amount(n * plan.essential - cash)}
              </b>
            </div>
          ),
        )}
      </article>
      <fieldset disabled={busy}>
        <div>
          <h2>支出与提取率</h2>
          <p>实时试算，保存后同步。</p>
          {(
            [
              ["monthly", "每月生活费", "元"],
              ["essential", "其中必要支出", "元"],
              ["rate", "假设年提取率", "%"],
            ] as const
          ).map(
            /* 输入期间保留小数点和空字符串。 */ ([key, label, unit]) => (
              <label key={key}>
                {label}
                <span>
                  <input
                    aria-label={label}
                    inputMode="decimal"
                    value={draft[key]}
                    onChange={
                      /* 编辑后清除上次提交错误。 */ (e) => {
                        setDraft({ ...draft, [key]: e.target.value });
                        setError("");
                      }
                    }
                  />
                  {unit}
                </span>
              </label>
            ),
          )}
        </div>
        <div>
          <h2>计入哪些资产</h2>
          <p>按人民币估值。请排除无法及时取用的资金，特别是未到期的存款；负债会自动从两项结果中扣除，无需勾选。</p>
          <table>
            <thead>
              <tr>
                <th>类别</th>
                <th>当前估值</th>
                <th>自由目标</th>
                <th>可动用</th>
              </tr>
            </thead>
            <tbody>
              {categories.map(
                /* 每一类独立展示估值和两列选择。 */ (key) => (
                  <tr key={key}>
                    <td>
                      <i style={{ background: meta[key].color }} />
                      {meta[key].name}
                    </td>
                    <td>
                      {sums.get(key) === null
                        ? "缺汇率"
                        : amount(Math.round(sums.get(key) ?? 0))}
                    </td>
                    {(["invest", "liquid"] as const).map(
                      /* 勾选只改变当前列。 */ (scope) => (
                        <td key={scope}>
                          <input
                            type="checkbox"
                            aria-label={
                              meta[key].name +
                              (scope === "invest"
                                ? "计入自由目标"
                                : "计入可动用资金")
                            }
                            checked={draft[scope].includes(key)}
                            onChange={
                              /* 切换资产选择。 */ () => toggle(scope, key)
                            }
                          />
                        </td>
                      ),
                    )}
                  </tr>
                ),
              )}
              {sums.has("liability") && (
                <tr className="fire-liability">
                  <td>
                    <i style={{ background: meta.liability.color }} />
                    {meta.liability.name}
                  </td>
                  <td>
                    {liability === null
                      ? "缺汇率"
                      : amount(-Math.round(liability ?? 0))}
                  </td>
                  <td colSpan={2}>已自动从两项结果扣除</td>
                </tr>
              )}
            </tbody>
          </table>
          {cash === null || invested === null ? (
            <p role="alert">
              所选资产或负债缺少汇率，相关结果暂不可用。请在总览刷新汇率。
            </p>
          ) : stale &&
            assets.some(
              /* 仅外币资产依赖换算。 */ (a) => a.currency !== "CNY",
            ) ? (
            <p>正在使用历史汇率，请在总览核对。</p>
          ) : null}
        </div>
        <div className="fire-actions">
          {(invalid || error) && <span role="alert">{invalid || error}</span>}
          <button
            disabled={!dirty}
            onClick={
              /* 恢复最近保存的试算参数。 */ () => {
                setDraft(fields(saved));
                setError("");
              }
            }
          >
            撤销修改
          </button>
          <button
            className="primary-button"
            disabled={!!invalid || (!dirty && !!saved.version)}
            onClick={save}
          >
            {busy ? "保存中…" : "保存设置"}
          </button>
        </div>
      </fieldset>
    </section>
  );
}
