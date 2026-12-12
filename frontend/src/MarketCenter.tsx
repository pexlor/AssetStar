import { useEffect, useState } from "react";
import "./market-center.css";

// SecurityStatus 展示单个证券独立的报价日期和历史日线覆盖。
type SecurityStatus = {
  name: string;
  category: string;
  code: string;
  quote: number;
  currency: string;
  quoteDate: string;
  quoteSource: string;
  historySource: string;
  dailyRows: number;
  firstDate: string;
  lastDate: string;
  checkedAt: string;
  error: string;
  pending: boolean;
};
// FXStatus 保存本人资产依赖的汇率及历史回补进度。
type FXStatus = {
  currency: string;
  rate: number;
  date: string;
  from: string;
  to: string;
  error: string;
  segments: number;
  days: number;
};
// RunStatus 表示当天自动同步结果。
type RunStatus = {
  slot: string;
  state: string;
  successCount: number;
  failureCount: number;
  error: string;
};
// Status 对应账户范围内的行情中心读取结果。
type Status = {
  date: string;
  securities: SecurityStatus[];
  fx: FXStatus[];
  scheduledRuns: RunStatus[];
};
// timeText 将服务器 UTC 时间显示为北京时间。
function timeText(raw: string) {
  return raw
    ? new Date(raw).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "尚未同步";
}
// readStatus 严格检查网络响应，避免将失败视为无持仓。
async function readStatus(signal: AbortSignal): Promise<Status> {
  const res = await fetch("/api/market/cache-status", { signal });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "读取行情状态失败");
  return data;
}

// MarketCenter 定时读取本人持仓行情，手动同步复用已有去重和后台重试。
export function MarketCenter() {
  const [data, setData] = useState<Status>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(
    /* 离开页面时取消请求和轮询。 */ () => {
      const ctrl = new AbortController();
      let timer: ReturnType<typeof setTimeout>;
      // poll 串行轮询，避免多个状态读取相互覆盖。
      async function poll() {
        try {
          setData(await readStatus(ctrl.signal));
          setError("");
        } catch (e) {
          if (!ctrl.signal.aborted)
            setError(e instanceof Error ? e.message : "读取失败");
        } finally {
          if (!ctrl.signal.aborted) timer = setTimeout(poll, 5000);
        }
      }
      void poll();
      return /* 释放读取与轮询。 */ () => {
        ctrl.abort();
        clearTimeout(timer);
      };
    },
    [revision],
  );
  // refresh 复用行情缓存入口发起异步补齐，结束后立即检查最新状态。
  async function refresh() {
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const res = await fetch("/api/market?days=1095&refresh=1");
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || "发起同步失败");
      setNotice("已请求同步，完成情况将在下方更新。");
      setRevision(/* 立即重读。 */ (n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "发起同步失败");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="history-section market-center" aria-label="行情中心">
      <div className="section-heading">
        <div>
          <span className="card-kicker">行情中心</span>
          <h2>行情与数据覆盖</h2>
        </div>
        <button
          className="primary-button compact"
          disabled={busy || !data?.securities.length}
          onClick={refresh}
        >
          {busy ? "正在请求…" : "同步持仓行情"}
        </button>
      </div>
      {error && (
        <p role="alert">
          {error}{" "}
          <button
            onClick={/* 失败时允许重新读取。 */ () => setRevision((n) => n + 1)}
          >
            重试
          </button>
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <p className="mc-caption">
        北京时间 {data?.date || "—"} · 自动同步 09:30 / 17:00
      </p>
      {!data && !error && <p>正在读取行情…</p>}
      {data && (
        <>
          <div className="mc-providers">
            {[
              ["腾讯财经", "证券报价 · A 股日线"],
              ["Yahoo Finance", "美股 / 港股日线"],
              ["东方财富", "基金净值 · 货币基金收益"],
              ["Frankfurter", "汇率 · 按年回补"],
            ].map(
              /* 数据源说明不伪装为实时连通状态。 */ ([title, detail]) => (
                <div key={title}>
                  <strong>{title}</strong>
                  <span>{detail}</span>
                </div>
              ),
            )}
          </div>
          <h3>我的持仓行情</h3>
          {data.securities.length === 0 && (
            <p>当前还没有需要行情的证券或基金。记录持仓后会显示数据覆盖。</p>
          )}
          <div className="mc-securities">
            {data.securities.map(
              /* 一行区分两种价格日期。 */ (s) => (
                <article key={s.category + ":" + s.code}>
                  <div className="mc-row">
                    <div>
                      <strong>{s.name}</strong>
                      <span>{s.code}</span>
                    </div>
                    <b>
                      {s.pending
                        ? "同步中"
                        : s.error
                          ? "同步异常"
                          : s.dailyRows
                            ? "已有缓存"
                            : "等待补齐"}
                    </b>
                  </div>
                  <div className="mc-grid">
                    <div>
                      <span>最新报价</span>
                      <strong>
                        {s.quote > 0
                          ? s.quote.toLocaleString("zh-CN", {
                              maximumFractionDigits: 6,
                            }) +
                            " " +
                            s.currency
                          : "暂无报价"}
                      </strong>
                      <span>
                        {s.quoteDate || "日期未知"} ·{" "}
                        {s.quoteSource || "来源待确认"}
                      </span>
                    </div>
                    <div>
                      <span>历史日线</span>
                      <strong>{s.dailyRows.toLocaleString()} 条</strong>
                      <span>
                        {s.firstDate
                          ? s.firstDate + " 至 " + s.lastDate
                          : "暂无历史"}
                      </span>
                      <span>{s.historySource}</span>
                    </div>
                  </div>
                  {s.quoteDate && s.lastDate && s.quoteDate !== s.lastDate && (
                    <p className="mc-difference">
                      报价日期 {s.quoteDate} · 日线截止 {s.lastDate}
                    </p>
                  )}
                  <div className="mc-caption">
                    最近检查 {timeText(s.checkedAt)}
                  </div>
                  {s.error && <p className="mc-error">{s.error}</p>}
                </article>
              ),
            )}
          </div>
          <h3>汇率与回补进度</h3>
          {data.fx.length === 0 && <p>当前资产均使用人民币。</p>}
          {data.fx.map(
            /* 完整覆盖与成功年度片段分别呈现。 */ (fx) => (
              <div className="mc-fx" key={fx.currency}>
                <div className="mc-row">
                  <strong>{fx.currency} / CNY</strong>
                  <strong>
                    {fx.rate > 0 ? fx.rate.toFixed(6) : "暂无汇率"}
                  </strong>
                </div>
                <p>
                  汇率日期 {fx.date || "未知"} · 历史 {fx.days.toLocaleString()}{" "}
                  条 · 已完成 {fx.segments} 个年度片段
                </p>
                <p>
                  {fx.from
                    ? "完整回补区间 " + fx.from + " 至 " + fx.to
                    : "完整区间尚未回补"}
                </p>
                {fx.error && <p className="mc-error">{fx.error}</p>}
              </div>
            ),
          )}
          <h3>今日自动任务</h3>
          {data.scheduledRuns.length === 0 && <p>今日尚无自动任务记录。</p>}
          {data.scheduledRuns.map(
            /* 仅显示真实保存的运行结果。 */ (job) => (
              <div className="mc-run" key={job.slot}>
                <strong>{job.slot}</strong>
                <span>
                  {{ complete: "已完成", failed: "失败", running: "运行中" }[
                    job.state
                  ] || job.state}{" "}
                  · 成功 {job.successCount} · 失败 {job.failureCount}
                </span>
                {job.error && <p className="mc-error">{job.error}</p>}
              </div>
            ),
          )}
        </>
      )}
    </section>
  );
}
