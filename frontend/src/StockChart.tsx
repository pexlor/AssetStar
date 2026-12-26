import { chartPalette } from "./WealthUI";
import { useEffect, useState, useMemo, useRef } from "react";
import * as ec from "echarts/core";
import { CandlestickChart, LineChart, BarChart } from "echarts/charts";
import {
  GridComponent,
  TooltipComponent,
  DataZoomComponent,
  AxisPointerComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import { aggregate, averages, macd, type Bar, type Period } from "./bars";
import "./stock-chart.css";

ec.use([
  CandlestickChart,
  LineChart,
  BarChart,
  GridComponent,
  TooltipComponent,
  DataZoomComponent,
  AxisPointerComponent,
  CanvasRenderer,
]);

const colors = ["#ca8004", "#3975da", "#aa52c7", "#008f9c"];
const windows = [5, 10, 20, 60];
// ChartData 仅包含该持仓的历史日线和计价单位。
type ChartData = { bars: Bar[]; currency: string; unit: string };

// compact 将成交量按万、亿缩写，保留真实零值。
function compact(n: number | null) {
  if (n === null) return "—";
  return n >= 1e8
    ? (n / 1e8).toFixed(2) + "亿"
    : n >= 1e4
      ? (n / 1e4).toFixed(2) + "万"
      : n.toLocaleString("zh-CN");
}

// StockChart 随持仓展开按需读取，日线覆盖变化时更新数据。
export default function StockChart({
  category,
  code,
  lastDate,
  count,
  dark,
}: {
  dark:boolean;
  category: string;
  code: string;
  lastDate: string;
  count: number;
}) {
  const [data, setData] = useState<ChartData>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    setError(false);
    // load 拒绝失败响应，忽略收起或切换后的旧请求。
    async function load() {
      try {
        const res = await fetch(
          "/api/market/bars?" + new URLSearchParams({ category, code }),
          { signal: ctrl.signal },
        );
        if (!res.ok) throw Error();
        const result = await res.json();
        if (!ctrl.signal.aborted) setData(result);
      } catch {
        if (!ctrl.signal.aborted) setError(true);
      }
    }
    void load();
    return () => ctrl.abort();
  }, [category, code, lastDate, count, retry]);
  if (error)
    return (
      <p role="alert">
        K 线读取失败　
        <button className="mc-retry" onClick={() => setRetry((n) => n + 1)}>
          重试
        </button>
      </p>
    );
  if (!data) return <p>读取历史行情…</p>;
  if (!data.bars.length) return <p>暂无完整 K 线，请同步行情后再查看。</p>;
  return (
    <section className="kc" aria-label={code + " K线图"}>
      <Chart data={data} dark={dark} />
      {count > data.bars.length && (
        <p>有 {count - data.bars.length} 个交易日缺少完整价格，图中已跳过。</p>
      )}
    </section>
  );
}

// Chart 在主图和副图之间联动十字光标，缩放时保留全历史指标。
function Chart({ data, dark }: { data: ChartData; dark:boolean }) {
  const [period, setPeriod] = useState<Period>("日K");
  const [adjust, setAdjust] = useState(false);
  const [indicator, setIndicator] = useState("成交量");
  const [cursor, setCursor] = useState<number>();
  const [reset, setReset] = useState(0);
  const [hidden, setHidden] = useState<number[]>([]);
  const host = useRef<HTMLDivElement>(null);
  const rows = useMemo(
    () => aggregate(data.bars, period, adjust),
    [data, period, adjust],
  );
  const ma = useMemo(() => windows.map((n) => averages(rows, n)), [rows]);
  const signals = useMemo(() => macd(rows), [rows]);
  const volume = indicator === "成交量";
  const digits = data.currency === "CNY" ? 3 : 2;
  const i =
    cursor !== undefined && cursor < rows.length ? cursor : rows.length - 1;
  const b = rows[i],
    prev = rows[i - 1]?.close;
  const change = prev ? (b.close / prev - 1) * 100 : null;
  const chart = useRef<ec.ECharts | null>(null);
  useEffect(() => {
    const node = host.current!;
    const palette=chartPalette(node);
    const {rise:up,fall:down}=palette;
    const c = ec.init(node);
    chart.current = c;
    const dates = rows.map((r) => r.date);
    const end = rows.length - 1;
    const start = Math.max(0, end - (node.clientWidth < 600 ? 44 : 99));
    const grid = { left: 4, right: 62 };
    // axis 两个面板使用同一个时间范围。
    const axis = (gridIndex: number) => ({
      type: "category",
      data: dates,
      gridIndex,
      axisLine: { lineStyle: { color: palette.grid } },
      axisTick: { show: false },
      axisLabel: {
        show: gridIndex === 1,
        hideOverlap: true,
        align: "left",
        color: palette.label,
        fontSize: 10,
      },
      axisPointer: { label: { show: gridIndex === 1 } },
    });
    // scale 价格轴独立缩放，副图始终保留零基准。
    const scale = (gridIndex: number) => ({
      gridIndex,
      position: "right",
      scale: !gridIndex,
      splitNumber: gridIndex ? 2 : 5,
      axisLabel: {
        color: palette.label,
        fontSize: 10,
        formatter: (v: number) =>
          gridIndex && volume
            ? compact(v).replace(/\.00(?=[万亿])/, "")
            : v.toFixed(gridIndex ? 3 : digits),
      },
      splitLine: { lineStyle: { color: palette.grid, type: "dashed" } },
    });
    // line 关闭点标记，避免密集数据遮挡蜡烛。
    const line = (
      name: string,
      values: (number | null)[],
      color: string,
      index = 0,
    ) => ({
      name,
      type: "line",
      xAxisIndex: index,
      yAxisIndex: index,
      data: values,
      showSymbol: false,
      lineStyle: { width: 1.35, color },
      silent: true,
    });
    c.setOption({
      animation: false,
      grid: [
        { ...grid, top: 10, height: "59%" },
        { ...grid, top: "66%", bottom: 62 },
      ],
      tooltip: {
        trigger: "axis",
        showContent: false,
        axisPointer: {
          type: "cross",
          snap: true,
          crossStyle: { color: palette.label },
        },
      },
      axisPointer: {
        link: [{ xAxisIndex: "all" }],
        label: { backgroundColor: "#384260", precision: digits },
      },
      xAxis: [axis(0), axis(1)],
      yAxis: [scale(0), scale(1)],
      dataZoom: ["inside", "slider"].map((type) => ({
        type,
        xAxisIndex: [0, 1],
        startValue: start,
        endValue: end,
        minValueSpan: Math.min(9, end),
        bottom: 5,
        height: 21,
        left: 5,
        right: 6,
        showDetail: false,
        brushSelect: false,
        borderColor: palette.grid,
        fillerColor: palette.soft,
        zoomOnMouseWheel: "ctrl",
        preventDefaultMouseMove: false,
      })),
      series: [
        {
          name: period,
          type: "candlestick",
          data: rows.map((r) => [r.open, r.close, r.low, r.high]),
          itemStyle: {
            color: palette.surface,
            color0: down,
            borderColor: up,
            borderColor0: down,
          },
          barMaxWidth: 22,
        },
        ...ma.map((values, j) => line("MA" + windows[j], values, colors[j])),
        {
          name: indicator,
          type: "bar",
          xAxisIndex: 1,
          yAxisIndex: 1,
          barMaxWidth: 22,
          data: rows.map((r, k) => ({
            value: volume ? r.volume : signals[k].hist,
            itemStyle: {
              color: (volume ? r.close >= r.open : signals[k].hist >= 0)
                ? up
                : down,
              opacity: 0.82,
            },
          })),
        },
        ...(volume
          ? []
          : [
              line(
                "DIF",
                signals.map((v) => v.dif),
                colors[0],
                1,
              ),
              line(
                "DEA",
                signals.map((v) => v.dea),
                colors[1],
                1,
              ),
            ]),
      ],
    });
    // track 按横轴索引读取当前蜡烛的价格和指标。
    function track(event: unknown) {
      const x = (
        event as { axesInfo?: { axisDim: string; value: number }[] }
      ).axesInfo?.find((a) => a.axisDim === "x");
      if (x) setCursor(x.value);
    }
    c.on("updateAxisPointer", track);
    c.on("globalout", () => setCursor(undefined));
    const resize = new ResizeObserver(() => {
      if (node.clientWidth) c.resize();
    });
    resize.observe(node);
    setCursor(undefined);
    return () => {
      resize.disconnect();
      c.dispose();
      chart.current = null;
    };
  }, [rows, ma, signals, indicator, volume, period, digits, reset, dark]);
  useEffect(() => {
    chart.current?.setOption({
      series: windows.map((n) => ({
        name: "MA" + n,
        lineStyle: { opacity: hidden.includes(n) ? 0 : 1 },
      })),
    });
  }, [hidden, rows, indicator, reset, dark]);
  return (
    <>
      <div className="kc-tools">
        <div>
          {(["日K", "周K", "月K"] as const).map((p) => (
            <button
              key={p}
              aria-pressed={p === period}
              onClick={() => setPeriod(p)}
            >
              {p}
            </button>
          ))}
        </div>
        <div>
          {["成交量", "MACD"].map((v) => (
            <button
              key={v}
              aria-pressed={v === indicator}
              onClick={() => setIndicator(v)}
            >
              {v}
            </button>
          ))}
        </div>
        <button aria-pressed={adjust} onClick={() => setAdjust(!adjust)}>
          {adjust ? "复权" : "不复权"}
        </button>
        <button onClick={() => setReset((n) => n + 1)}>复位</button>
      </div>
      <div className="kc-values" aria-live="off">
        <strong>{b.date}</strong>
        {["开", "高", "低", "收"].map((s, j) => {
          const v = [b.open, b.high, b.low, b.close][j];
          return (
            <span key={s}>
              {s}{" "}
              <b
                style={{
                  color: !prev || v === prev ? "inherit" : v > prev ? "var(--ws-rise)" : "var(--ws-fall)",
                }}
              >
                {v.toFixed(digits)}
              </b>
            </span>
          );
        })}
        {change !== null && (
          <b style={{ color: change >= 0 ? "var(--ws-rise)" : "var(--ws-fall)" }}>
            {change > 0 ? "+" : ""}
            {change.toFixed(2)}%
          </b>
        )}
        <span>
          量{" "}
          <b>
            {compact(b.volume)}
            {data.unit}
          </b>
        </span>
      </div>
      <div className="kc-ma">
        {windows.map((n, j) => (
          <button
            key={n}
            aria-pressed={!hidden.includes(n)}
            style={{ color: colors[j] }}
            onClick={() =>
              setHidden((old) =>
                old.includes(n) ? old.filter((v) => v !== n) : [...old, n],
              )
            }
          >
            MA{n} {ma[j][i]?.toFixed(digits) ?? "—"}
          </button>
        ))}
      </div>
      <div
        className="kc-plot"
        ref={host}
        role="img"
        aria-label={period + "与" + indicator + "，价格单位 " + data.currency}
      />
      <div className="kc-foot">
        {volume ? (
          <span>成交量 · {data.unit}</span>
        ) : (
          <span>
            MACD (12,26,9)　DIF {signals[i].dif.toFixed(3)}　DEA{" "}
            {signals[i].dea.toFixed(3)}　柱 {signals[i].hist.toFixed(3)}
          </span>
        )}
        <span>拖动平移 · 双指或底部滑块缩放</span>
      </div>
    </>
  );
}
