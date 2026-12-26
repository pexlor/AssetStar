import { pollQuotes, type LiveQuote } from "./live-quotes";
import { MarketError } from "./MarketError";
import { marketErrorText } from "./market-cache";
import { lazy, memo, Suspense, useEffect, useState } from "react";
import "./market-center.css";

// 仅在首次展开证券时下载图表模块。
const StockChart = memo(lazy(() => import("./StockChart")));

// 汇率走势图与股票图表共享按需加载的绘图库。
const FXChart = memo(lazy(() => import("./FXChart")));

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
  chartable: boolean;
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

// 市场分类与账本的资产类型一致，货币基金归在基金页。
const marketViews = [
  ["stock", "股票"], ["fund", "基金"], ["fx", "汇率"], ["sync", "同步记录"],
] as const;
type MarketView = typeof marketViews[number][0];

// MarketCenter 默认显示首个分类，切换分类时卸载图表，仅查看证券时轮询报价。
export function MarketCenter() {
  const [view, setView] = useState<MarketView>(marketViews[0][0]);
  const [opened,setOpened]=useState<Record<string,boolean>>({});
  const [data, setData] = useState<Status>();
  const [seconds,setSeconds] = useState(Number(localStorage.getItem("quoteSeconds")) || 1);
  const [quotes,setQuotes] = useState<Record<string,LiveQuote>>({});
  const [quoteWarning,setQuoteWarning] = useState("");
  const securitiesView = view === "stock" || view === "fund";
  const count = securitiesView ? data?.securities.length ?? 0 : 0;
  const rows = data?.securities.filter(/* 按用户记录的类别归组，交易所基金仍在基金页。 */ row =>
    row.category === view || (view === "fund" && row.category === "money")
  ) ?? [];
  const categoryName = view === "stock" ? "股票" : "基金";
  useEffect(/* 只在持仓列表有数据时请求实时报价，切换频率时取消旧请求。 */ () => {
    if (!count) return;
    return pollQuotes(/* 保留失败品种的上一笔报价。 */ latest => {
      setQuotes(/* 合并本次成功报价。 */ old=>({...old,...latest}));
      setQuoteWarning(Object.keys(latest).length<count ? "部分报价暂未更新，显示最近可用价格" : "");
    }, /* 登录失效提示。 */ ()=>setQuoteWarning("请重新登录"), seconds*1000);
  },[count,seconds]);
  const [error, setError] = useState("");
  const [syncError, setSyncError] = useState("");
  const headerError = [syncError, count && quoteWarning].filter(Boolean).join("\n");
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
  // refresh 请求近期同步，将未能排队的证券汇总到标题旁，再读取任务状态。
  async function refresh() {
    setBusy(true);
    setNotice("");
    setSyncError("");
    try {
      const res = await fetch("/api/market?refresh=recent");
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || "发起同步失败");
      const failures = marketErrorText(result.errors ?? []);
      if (failures) setSyncError(failures);
      else setNotice("已请求同步");
      setRevision(/* 立即重读。 */ (n) => n + 1);
    } catch (e) {
      setSyncError(e instanceof Error ? e.message : "发起同步失败");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="market-center" aria-label="行情中心">
      <div className="mc-views" role="group" aria-label="行情分类">
        {marketViews.map(/* 只渲染选中分类，避免图表占用其他分类的页面空间。 */ ([key, label]) => (
          <button key={key} type="button" aria-pressed={view === key}
            onClick={/* 从长列表切换时回到分类起点，收起旧图表。 */ event => {
              if (key === view) return;
              if (window.scrollY > 0) event.currentTarget.closest(".market-center")?.scrollIntoView({ block: "start" });
              setOpened({});
              setView(key);
            }}>{label}</button>
        ))}
      </div>
      {error && <div className="mc-feedback" role="alert">
        {error}
        <button className="mc-retry" onClick={/* 立即重试行情状态。 */ () => setRevision(n => n + 1)}>重试</button>
      </div>}
      {!data && !error && <p role="status">正在读取行情…</p>}
      {securitiesView && data && (
        <section className="mc-panel" key={view}>
          <div className="section-heading">
            <h2>{categoryName}持仓<small>{rows.length}</small>
              {headerError && <MarketError label="查看行情异常" message={headerError} />}
            </h2>
            <label>报价刷新 <select value={seconds} onChange={/* 保存刷新间隔。 */ event=>{
              setSeconds(Number(event.target.value));
              localStorage.setItem("quoteSeconds",event.target.value);
            }}>
              {[1,3,5,10,30,60].map(/* 提供不同刷新频率。 */ n=><option key={n} value={n}>{n} 秒</option>)}
            </select></label>
            <button
              className="primary-button compact"
              disabled={busy || !data?.securities.length}
              onClick={refresh}
            >
              {busy ? "正在请求…" : "同步全部持仓"}
            </button>
          </div>
          {notice && <p role="status">{notice}</p>}
          {rows.length === 0 ? (
            <p className="mc-empty">暂无{categoryName}持仓</p>
          ) : (
            <div className="mc-columns mc-head">
              <span>名称 / 代码</span>
              <span>最新报价</span>
              <span>报价日期</span>
            </div>
          )}
          {rows.map(/* 仅在实时报价不早于缓存时替换。 */ row=>{
            const q=quotes[row.category+":"+row.code.trim().toUpperCase()];
            return q && (!row.quoteDate || q.date>=row.quoteDate)
              ? {...row,quote:q.price,quoteDate:q.date,currency:q.currency,quoteSource:"实时报价"}
              : row;
          }).map(
            /* 日线与报价日期不一致时，在列表中直接提示。 */ (s) => (
              <article className="mc-item" key={s.category + ":" + s.code}>
                <details onToggle={/* 收起时释放图表和行情请求。 */ event=>{
                    const open=event.currentTarget.open;
                    setOpened(old=>({...old,[s.category+":"+s.code]:open}));
                  }}>
                  <summary className="mc-columns">
                    <span className="mc-name">
                      <span className="mc-title">
                        <strong>{s.name.split(/[｜|]/).pop()?.trim() || s.code}</strong>
                        {s.error && <MarketError label={`查看 ${s.code} 行情异常`} message={s.error} />}
                      </span>
                      <small>{s.code}{s.chartable && <span className="mc-k">K线</span>}</small>
                    </span>
                    <strong className="mc-price">
                      {s.quote > 0
                        ? s.quote.toLocaleString("zh-CN", {
                            maximumFractionDigits: 6,
                          }) + " " + s.currency
                        : "暂无报价"}
                    </strong>
                    <span className="mc-date">
                      {s.quoteDate || (s.quote > 0 ? "日期未知" : "—")}
                      {s.lastDate && s.quoteDate && s.quoteDate !== s.lastDate && (
                        <small>日线至 {s.lastDate}</small>
                      )}
                    </span>
                  </summary>
                  {s.chartable && opened[s.category+":"+s.code] && (
                    <Suspense fallback={<p>正在载入图表…</p>}>
                      <StockChart category={s.category} code={s.code} lastDate={s.lastDate} count={s.dailyRows} />
                    </Suspense>
                  )}
                  <div className="mc-info">
                    <span>报价来源　{s.quoteSource || "未知"}</span>
                    <span>
                      日线　{s.dailyRows.toLocaleString()} 条
                      {s.firstDate && ` · ${s.firstDate} 至 ${s.lastDate}`}
                      {s.historySource && " · " + s.historySource}
                    </span>
                    <span>最近检查　{timeText(s.checkedAt)}</span>
                  </div>
                </details>
              </article>
            ),
          )}
        </section>
      )}
      {view === "fx" && data && (
        <section className="mc-panel">
          <h2>外币兑人民币<small>{data.fx.length}</small></h2>
          {!data.fx.length && <p className="mc-empty">暂无外币持仓，可在<a href="#overview">总览</a>查看常用汇率。</p>}
          {data.fx.map(
            /* 展开汇率可查看完整区间和已完成的年度片段。 */ (fx) => (
              <div className="mc-item" key={fx.currency}>
                <details onToggle={/* 仅对展开的币种加载历史。 */ event => {
                    const open = event.currentTarget.open;
                    setOpened(old => ({...old, ["fx:" + fx.currency]: open}));
                  }}>
                  <summary className="mc-columns mc-fx">
                    <span className="mc-title">
                      <strong>{fx.currency} / CNY</strong><span className="mc-k">走势</span>
                      {fx.error && <MarketError label={`查看 ${fx.currency} 汇率异常`} message={fx.error} />}
                    </span>
                    <strong className="mc-price">
                      {fx.rate > 0 ? fx.rate.toFixed(6) : "暂无汇率"}
                    </strong>
                    <span className="mc-date">{fx.date || (fx.rate > 0 ? "日期未知" : "—")}</span>
                  </summary>
                  {opened["fx:" + fx.currency] && (
                    <Suspense fallback={<p>正在加载汇率走势…</p>}>
                      <FXChart currency={fx.currency} days={fx.days} date={fx.date} rate={fx.rate} />
                    </Suspense>
                  )}
                  <div className="mc-info">
                    <span>历史 {fx.days.toLocaleString()} 条 · 已完成 {fx.segments} 个年度片段</span>
                    <span>{fx.from ? `完整回补区间　${fx.from} 至 ${fx.to}` : "尚未完整回补"}</span>
                  </div>
                </details>
              </div>
            ),
          )}
        </section>
      )}
      {view === "sync" && data && (
        <section className="mc-panel">
          <div className="mc-schedule">
            <h3>今日自动同步</h3>
            <span>北京时间 09:30 / 17:00</span>
          </div>
          {data.scheduledRuns.map(
            /* 仅显示当天已保存的任务结果。 */ (job) => (
              <div className="mc-run" key={job.slot}>
                <strong>{job.slot}</strong>
                <span>
                  {{ complete: "已完成", failed: "失败", running: "运行中" }[
                    job.state
                  ] || job.state} · 成功 {job.successCount} · 失败 {job.failureCount}
                </span>
                {job.error && <MarketError label={`查看 ${job.slot} 同步异常`} message={job.error} />}
              </div>
            ),
          )}
          <details className="mc-sources">
            <summary>数据来源</summary>
            <div className="mc-info">
              <span>腾讯财经 · 证券报价、A 股日线</span>
              <span>Yahoo Finance · 美股、港股日线</span>
              <span>东方财富 · 基金净值、货币基金收益</span>
              <span>Frankfurter · 汇率、年度回补</span>
            </div>
          </details>
        </section>
      )}
    </section>
  );
}
