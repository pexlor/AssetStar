import { chartPalette } from "./WealthUI";
import { useState, useRef, useMemo, useEffect } from "react";
import * as ec from "echarts/core";
import { LineChart } from "echarts/charts";
import {
  GridComponent,
  TooltipComponent,
  AxisPointerComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import { fxWindow, type RatePoint } from "./fx-series";
import "./fx-chart.css";

ec.use([
  LineChart,
  GridComponent,
  TooltipComponent,
  AxisPointerComponent,
  CanvasRenderer,
]);
const ranges = [
  [1, "1个月"],
  [3, "3个月"],
  [12, "1年"],
  [36, "3年"],
  [0, "全部"],
] as const;

// FXChart 只在币种展开后读取历史，最新日期或报价变化时刷新。
export default function FXChart({
  currency,
  days,
  date,
  rate,
  dark,
}: {
  dark:boolean;
  currency: string;
  days: number;
  date: string;
  rate: number;
}) {
  const [points, setPoints] = useState<RatePoint[]>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [months, setMonths] = useState(3);
  useEffect(() => {
    const ctrl = new AbortController();
    setFailed(false);
    // load 忽略已收起图表的请求结果。
    async function load() {
      try {
        const res = await fetch(
          "/api/market/fx-history?" + new URLSearchParams({ currency }),
          { signal: ctrl.signal },
        );
        if (!res.ok) throw Error();
        const data = await res.json();
        if (!ctrl.signal.aborted) setPoints(data.points);
      } catch {
        if (!ctrl.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => ctrl.abort();
  }, [currency, days, date, rate, retry]);
  const rows = useMemo(() => fxWindow(points ?? [], months), [points, months]);
  if (failed)
    return (
      <p role="alert">
        汇率历史读取失败　
        <button className="mc-retry" onClick={() => setRetry((n) => n + 1)}>
          重试
        </button>
      </p>
    );
  if (!points) return <p>读取汇率历史…</p>;
  if (!rows.length) return <p>暂无历史汇率</p>;
  const first = rows[0],
    last = rows[rows.length - 1];
  const change = (last.rate / first.rate - 1) * 100;
  const rates = rows.map((p) => p.rate);
  return (
    <section className="fxc" aria-label={currency + " 兑人民币走势"}>
      <div className="fxc-head">
        <span>
          1 {currency} = <b>{last.rate.toFixed(6)}</b> CNY
        </span>
        <div role="group" aria-label="汇率区间">
          {ranges.map(([n, label]) => (
            <button
              key={n}
              aria-pressed={months === n}
              onClick={() => setMonths(n)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {rows.length === 1 ? (
        <p>{last.date} · 所选区间仅有一条记录</p>
      ) : (
        <>
          <div className="fxc-stats">
            <span>
              {first.date} 至 {last.date}
            </span>
            <span>
              区间涨跌{" "}
              <b
                style={{
                  color:
                    change > 0 ? "var(--ws-rise)" : change < 0 ? "var(--ws-fall)" : "inherit",
                }}
              >
                {change > 0 ? "+" : ""}
                {change.toFixed(2)}%
              </b>
            </span>
            <span>
              最高 <b>{Math.max(...rates).toFixed(6)}</b>
            </span>
            <span>
              最低 <b>{Math.min(...rates).toFixed(6)}</b>
            </span>
          </div>
          <Curve dark={dark} rows={rows} currency={currency} />
        </>
      )}
    </section>
  );
}

// Curve 用实际日期定位汇率点，悬停或触摸时显示原始六位小数。
function Curve({ rows, currency, dark }: { rows: RatePoint[]; currency: string; dark:boolean }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = host.current!;
    const palette=chartPalette(node);
    const chart = ec.init(node);
    const span =
      Date.parse(rows[rows.length - 1].date) - Date.parse(rows[0].date);
    // draw 通过容器宽度控制日期密度，避免移动端标签重叠。
    function draw() {
      if (!node.clientWidth) return;
      chart.resize();
      chart.setOption({
        animation: false,
        useUTC: true,
        grid: { left: 4, right: 8, top: 14, bottom: 8, containLabel: true },
        tooltip: {
          trigger: "axis",
          confine: true,
          renderMode: "richText",
          axisPointer: {
            type: "line",
            snap: true,
            lineStyle: { color: palette.accent, type: "dashed" },
          },
          formatter: ([p]: { dataIndex: number }[]) => {
            const row = rows[p.dataIndex];
            return (
              row.date +
              "\n1 " +
              currency +
              " = " +
              row.rate.toFixed(6) +
              " CNY"
            );
          },
        },
        xAxis: {
          type: "time",
          min: "dataMin",
          max: "dataMax",
          splitNumber: node.clientWidth < 540 ? 3 : 7,
          minInterval: 86400000,
          axisLine: { lineStyle: { color: palette.grid } },
          axisTick: { show: false },
          axisLabel: {
            color: palette.label,
            fontSize: 11,
            hideOverlap: true,
            showMinLabel: false,
            showMaxLabel: false,
            formatter: (t: number) => {
              const date = new Date(t).toISOString();
              return span > 31536000000 ? date.slice(0, 7) : date.slice(5, 10);
            },
          },
        },
        yAxis: {
          type: "value",
          scale: true,
          position: "right",
          splitNumber: 4,
          axisLabel: { fontSize: 11, color: palette.label },
          splitLine: { lineStyle: { type: "dashed", color: palette.grid } },
        },
        series: [
          {
            type: "line",
            data: rows.map((p) => [Date.parse(p.date), p.rate]),
            showSymbol: false,
            symbol: "circle",
            symbolSize: 7,
            itemStyle: { color: palette.accent },
            lineStyle: { width: 2 },
            areaStyle: {
              color: new ec.graphic.LinearGradient(0, 0, 0, 1, [
                { offset: 0, color: palette.soft },
                { offset: 1, color: "transparent" },
              ]),
            },
          },
        ],
      });
    }
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(node);
    return () => {
      observer.disconnect();
      chart.dispose();
    };
  }, [rows, currency, dark]);
  return (
    <div
      className="fxc-plot"
      ref={host}
      role="img"
      aria-label={currency + " 兑人民币汇率折线图"}
    />
  );
}
