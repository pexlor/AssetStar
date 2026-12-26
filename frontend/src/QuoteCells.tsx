import { formatChange } from "./market-cache";
import { useEffect, useState } from "react";
import { quoteView, type Tape } from "./quote-view";
import type { Bar } from "./bars";
import type { RatePoint } from "./fx-series";

// 仅在持仓范围或历史覆盖变化时重新读取本地数据，不跟随报价秒级轮询。
export function useTapes(signature: string) {
  const [state, setState] = useState<{ key: string; values: Record<string, Tape>; failed: boolean }>();
  useEffect(
    /* 每次切换分类释放待处理的历史请求。 */ () => {
      const queue: [string, string, number, string][] = JSON.parse(signature);
      const ctrl = new AbortController();
      const values: Record<string, Tape> = {};
      let failed = false;
      // 最多并发三路，统一保留最近二十一个有效价格。
      async function load() {
        while (queue.length && !ctrl.signal.aborted) {
          const [category, code, count] = queue.shift()!;
          const fx = category === "fx";
          try {
            const url = fx
              ? "fx-history?" + new URLSearchParams({ currency: code })
              : "bars?" + new URLSearchParams({ category, code });
            const response = await fetch("/api/market/" + url, { signal: ctrl.signal });
            if (!response.ok) throw Error();
            const data = await response.json();
            // 日线接口会跳过不完整行，缺行时不把较早收盘误作前收。
            if (!fx && data.bars.length !== count) continue;
            const points = fx
              ? (data.points as RatePoint[])
                  .slice(-21)
                  .map(/* 外币对人民币。 */ (p) => ({ date: p.date, price: p.rate }))
              : (data.bars as Bar[])
                  .slice(-21)
                  .map(/* 使用原始收盘价。 */ (b) => ({ date: b.date, price: b.close }));
            values[category + ":" + code] = { currency: fx ? "CNY" : data.currency, points };
          } catch {
            if (!ctrl.signal.aborted) failed = true;
          }
        }
      }
      void Promise.all([load(), load(), load()]).then(
        /* 避免旧分类响应覆盖。 */ () => {
          if (!ctrl.signal.aborted) setState({ key: signature, values, failed });
        },
      );
      return /* 取消未完成读取。 */ () => ctrl.abort();
    },
    [signature],
  );
  return state?.key === signature ? state : undefined;
}
// 同一份读数供桌面与手机使用，保留变化方向的符号。
export function QuoteCells({ view }: { view: ReturnType<typeof quoteView> }) {
  const tone = !view || !view.change ? "" : view.change > 0 ? "ws-rise" : "ws-fall";
  const percent = view && formatChange(view.price, view.previous);
  const title = view ? "比较基准 " + view.reference : "暂无同币种可比历史";
  return (
    <>
      <span title={title} className={"ws-diff " + tone}>
        {view
          ? view.change.toLocaleString("zh-CN", { signDisplay: "exceptZero", maximumFractionDigits: 6 })
          : "—"}
      </span>
      <span
        title={title}
        aria-label={percent ? title + " 涨跌幅 " + percent.text : title}
        className={
          "ws-rate " +
          (percent?.direction === "up" ? "ws-rise" : percent?.direction === "down" ? "ws-fall" : "")
        }
      >
        {percent?.text ?? "—"}
      </span>
      <span className={"ws-mini " + tone}>
        {view?.line ? (
          <svg viewBox="0 0 100 32" aria-label="最近最多20个报价点">
            <polyline
              points={view.line}
              strokeWidth="1.8"
              stroke="currentColor"
              strokeLinejoin="round"
              fill="none"
            />
          </svg>
        ) : (
          "—"
        )}
      </span>
    </>
  );
}
// 行情共用表头。
export function QuoteHead({ fx = false }: { fx?: boolean }) {
  return (
    <div className="mc-columns mc-head">
      <span>{fx ? "币种" : "名称 / 代码"}</span>
      <span>最新报价</span>
      <span>涨跌额</span>
      <span>涨跌幅</span>
      <span>近期走势</span>
      <span>报价日期</span>
    </div>
  );
}
