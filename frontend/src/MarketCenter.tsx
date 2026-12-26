import { QuoteCells, QuoteHead, useTapes } from "./QuoteCells";
import { quoteView } from "./quote-view";
import { pollQuotes, type LiveQuote } from "./live-quotes";
import { InfoHint, MarketError } from "./MarketError";
import { marketErrorText, priceReference, type PriceReference } from "./market-cache";
import { lazy, memo, Suspense, useEffect, useState } from "react";
import "./market-center.css";

// 仅在首次展开证券时下载图表模块。
const StockChart = memo(lazy(() => import("./StockChart")));

// 汇率走势图与股票图表共享按需加载的绘图库。
const FXChart = memo(lazy(() => import("./FXChart")));

// SecurityStatus 展示单个证券独立的报价日期和历史日线覆盖。
type SecurityStatus = {
  references?: PriceReference[];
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
  references?: PriceReference[];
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
// readStatus 检查网络响应，并将股票排在基金前，保留同类持仓的原有顺序。
async function readStatus(signal: AbortSignal): Promise<Status> {
  const res = await fetch("/api/market/cache-status", { signal });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "读取行情状态失败");
  data.securities.sort(
    /* 股票优先，基金和货币基金随后，汇率由列表下方的独立区域展示。 */
    (a: SecurityStatus, b: SecurityStatus) => Number(b.category === "stock") - Number(a.category === "stock"),
  );
  return data;
}

// 市场分类与账本的资产类型一致，货币基金归在基金页。
const marketViews = [
  ["stock", "股票"], ["fund", "基金"], ["fx", "汇率"], ["sync", "同步记录"],
] as const;
type MarketView = typeof marketViews[number][0];

// MarketCenter 默认显示首个分类，切换分类时卸载图表，仅查看证券时轮询报价。
export function MarketCenter({userId,dark}:{userId:number;dark:boolean}) {
  const favoriteKey="market-stars-"+userId;
  const [stars,setStars]=useState<string[]>(/* 按用户隔离自选，兼容无效的本地记录。 */ ()=>{
    try{const saved=JSON.parse(localStorage.getItem(favoriteKey)||"[]");return Array.isArray(saved)?saved:[]}
    catch{return []}
  });
  const [onlyStars,setOnlyStars]=useState(false);
  const [query,setQuery]=useState("");
  const [sort,setSort]=useState("");
  const [updated,setUpdated]=useState("");
  const [retryTape,setRetryTape]=useState(0);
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
  const signature=JSON.stringify(securitiesView?rows.filter(/* 只有支持日线的证券可比较。 */ s=>s.chartable&&s.dailyRows>0)
    .map(/* 仅历史覆盖变化触发重读。 */ s=>[s.category,s.code,s.dailyRows,s.lastDate,retryTape]):
    view==="fx"?data?.fx.map(/* 使用本地年度回补记录。 */ f=>["fx",f.currency,f.days,f.date,retryTape])??[]:[]);
  const tapes=useTapes(signature);
  const search=query.trim().toLowerCase();
  const visible=rows.map(/* 与原图表共用报价日期校验，过时报价不得覆盖缓存。 */ row=>{
    const q=quotes[row.category+":"+row.code.trim().toUpperCase()];
    const s=q&&(!row.quoteDate||q.date>=row.quoteDate)?{...row,quote:q.price,quoteDate:q.date,currency:q.currency,quoteSource:"实时报价"}:row;
    const key=s.category+":"+s.code;
    return {...s,key,change:s.category==="money" ? undefined : quoteView(tapes?.values[key],s.quote,s.quoteDate,s.currency,priceReference(s.quoteDate,s.currency,s.references))}
  }).filter(/* 按持仓搜索和本机自选过滤。 */ s=>(!onlyStars||stars.includes(s.key))&&(s.name+" "+s.code).toLowerCase().includes(search))
    .sort(/* 未知涨跌始终排在最后。 */ (a,b)=>{
      if(sort==="name")return a.name.localeCompare(b.name,"zh-CN");
      if(sort==="date")return b.quoteDate.localeCompare(a.quoteDate);
      if(!sort)return 0;
      if(!a.change||!b.change)return Number(!!b.change)-Number(!!a.change);
      return (a.change.rate-b.change.rate)*(sort==="asc"?1:-1)
    });
  const categoryName = view === "stock" ? "股票" : "基金";
  useEffect(/* 只在持仓列表有数据时请求实时报价，切换频率时取消旧请求。 */ () => {
    if (!count) return;
    return pollQuotes(/* 保留失败品种的上一笔报价。 */ latest => {
      if(Object.keys(latest).length)setUpdated(new Date().toLocaleTimeString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false}));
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
              setQuery("");setOnlyStars(false);setUpdated("");setView(key);
            }}>{label}</button>
        ))}
      </div>
      {error && <div className="mc-feedback" role="alert">
        {error}
        <button className="mc-retry" onClick={/* 立即重试行情状态。 */ () => setRevision(n => n + 1)}>重试</button>
      </div>}
      {!data && !error && <div className="ws-skeleton" role="status">正在读取行情…</div>}
      {tapes?.failed&&<p role="alert">部分历史价格读取失败　<button className="mc-retry" onClick={/* 仅重读本地价格。 */ ()=>setRetryTape(n=>n+1)}>重试</button></p>}
      {securitiesView && data && (
        <section className="mc-panel ws-securities" key={view}>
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
          {rows.length>0&&<div className="ws-filters">
            <input type="search" aria-label="搜索名称或代码" placeholder="搜索名称或代码" value={query} onChange={/* 即时筛选。 */ e=>setQuery(e.target.value)}/>
            <button className="ws-reset" aria-pressed={onlyStars} onClick={/* 仅查看自选。 */ ()=>setOnlyStars(!onlyStars)}>仅自选</button>
            <select aria-label="行情排序" value={sort} onChange={/* 切换排序。 */ e=>setSort(e.target.value)}>
              <option value="">持仓顺序</option><option value="desc">涨幅优先</option><option value="asc">跌幅优先</option><option value="date">报价日期</option><option value="name">按名称</option>
            </select>
            <small>{updated?"报价接收 "+updated+" 北京时间":"显示最近可用报价"}<InfoHint label="涨跌计算说明" message="以最近一次未复权收盘价为基准。缺少数据时显示 —。" /></small>
          </div>}
          {rows.length === 0 ? (
            <p className="mc-empty">暂无{categoryName}持仓，<a href="#assets">前往资产管理</a></p>
          ) : (
            <QuoteHead/>
          )}
          {rows.length>0&&!visible.length&&<p className="mc-empty">没有匹配的持仓　<button className="mc-retry" onClick={/* 恢复当前分类。 */ ()=>{setQuery("");setOnlyStars(false)}}>清除筛选</button></p>}
          {visible.map(/* 自选标记独立于展开操作。 */ s=>(
              <article className="mc-item ws-security" key={s.key}>
                <button className="ws-icon ws-star" aria-label={s.code+" 自选"} aria-pressed={stars.includes(s.key)} onClick={/* 仅保存自选代码，不写入账本。 */ ()=>{
                  const next=stars.includes(s.key)?stars.filter(/* 移除选中代码。 */ x=>x!==s.key):[...stars,s.key];
                  try{localStorage.setItem(favoriteKey,JSON.stringify(next));setStars(next)}catch{setNotice("无法保存自选，请检查浏览器存储设置")}
                }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.8 5.7 6.3.9-4.6 4.4 1.1 6.3-5.6-3-5.6 3 1.1-6.3-4.6-4.4 6.3-.9Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"/></svg></button>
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
                    <QuoteCells view={s.change}/>
                    <span className="mc-date">
                      {s.quoteDate || (s.quote > 0 ? "日期未知" : "—")}
                      {s.lastDate && s.quoteDate && s.quoteDate !== s.lastDate && (
                        <small>日线至 {s.lastDate}</small>
                      )}
                    </span>
                  </summary>
                  {s.chartable && opened[s.category+":"+s.code] && (
                    <Suspense fallback={<p>正在载入图表…</p>}>
                      <StockChart dark={dark} category={s.category} code={s.code} lastDate={s.lastDate} count={s.dailyRows} />
                    </Suspense>
                  )}
                  <div className="mc-info">
                    {s.change&&<span>涨跌基准　{s.change.reference} 未复权收盘</span>}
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
          <h2>外币兑人民币<small>{data.fx.length}</small>{data.fx.length > 0 && <InfoHint label="汇率涨跌说明" message="涨跌与上一条可用的汇率记录比较。" />}</h2>
          {!data.fx.length && <p className="mc-empty">暂无外币持仓，可在<a href="#overview">总览</a>查看常用汇率。</p>}
          {data.fx.length>0&&<QuoteHead fx/>}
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
                    <QuoteCells view={quoteView(tapes?.values["fx:"+fx.currency],fx.rate,fx.date,"CNY",priceReference(fx.date,"CNY",fx.references))}/>
                    <span className="mc-date">{fx.date || (fx.rate > 0 ? "日期未知" : "—")}</span>
                  </summary>
                  {opened["fx:" + fx.currency] && (
                    <Suspense fallback={<p>正在加载汇率走势…</p>}>
                      <FXChart dark={dark} currency={fx.currency} days={fx.days} date={fx.date} rate={fx.rate} />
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
          {!data.scheduledRuns.length&&<p className="mc-empty">今天还没有同步记录</p>}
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
