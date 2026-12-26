// <!-- Lucian UX/UI Prompt #096 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#096 -->
import { useMemo, useState, type PointerEvent } from "react";
import { nearestHistoryIndex, recentWeek } from "./history-chart";
import { Segments } from "./WealthUI";

// 只读净资产快照，金额保留账本分单位。
type Snapshot = { snapshot_date: string; total_cny: number };
const ranges = [
  [7, "7天"],
  [30, "30天"],
  [90, "90天"],
  [0, "全部"],
] as const;
// 使用实际日期间距绘制轨迹，指针与键盘仅吸附到已保存的快照。
export function NetTrend({
  history,
  money,
  masked,
}: {
  history: Snapshot[];
  money: (n: number, digits?: number) => string;
  masked: boolean;
}) {
  const [days, setDays] = useState<number>(90);
  const [hover, setHover] = useState<number | null>(null);
  const today = recentWeek().to;
  const { rows, points, path, low, high } = useMemo(
    /* 区间截取不插补缺少的日期。 */ () => {
      const from = new Date(Date.parse(today) - (days - 1) * 86400000).toISOString().slice(0, 10);
      const rows = days
        ? history.filter(
            /* 按北京时间的自然日期筛选。 */ (r) => r.snapshot_date >= from && r.snapshot_date <= today,
          )
        : history;
      const values = rows.map(/* 提取账本分值。 */ (r) => r.total_cny);
      const low = Math.min(...values),
        high = Math.max(...values);
      const start = Date.parse(rows[0]?.snapshot_date),
        span = Math.max(1, Date.parse(rows.at(-1)?.snapshot_date ?? "") - start);
      const points = rows.map(
        /* 按实际日期和金额定位。 */ (r) => ({
          x: (1000 * (Date.parse(r.snapshot_date) - start)) / span,
          y: high === low ? 100 : 184 - (168 * (r.total_cny - low)) / (high - low),
        }),
      );
      const path = points.map(/* 连接原始观测点。 */ (p, i) => (i ? "L" : "M") + p.x + " " + p.y).join("");
      return { rows, points, path, low, high };
    },
    [history, days, today],
  );
  const last = rows.length - 1,
    index = Math.min(last, hover ?? last),
    r = rows[index],
    p = points[index];
  const initial = rows[0]?.total_cny,
    delta = r ? r.total_cny - initial : 0;
  // 触摸与鼠标共用相同的定位算法。
  function locate(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    setHover(nearestHistoryIndex(((e.clientX - box.left) * 1000) / box.width, points));
  }
  // 清除读数，恢复区间末值。
  function reset() {
    setHover(null);
  }
  return (
    <div className="ws-trend">
      <div className="ws-heading">
        <h2>
          <a href="#history">净资产走势</a>
        </h2>
        <Segments
          label="净资产区间"
          options={ranges}
          value={days}
          onChange={
            /* 重置读数。 */ (n) => {
              setDays(n);
              reset();
            }
          }
        />
      </div>
      {masked ? (
        <div className="ws-blank">金额已隐藏</div>
      ) : last < 1 ? (
        <div className="ws-blank">
          {r ? (
            <>
              <strong>
                {r.snapshot_date}　{money(r.total_cny, 2)}
              </strong>
              <span>再记录一天即可查看变化</span>
            </>
          ) : history.length ? (
            "所选区间没有快照"
          ) : (
            "记录资产后，这里将显示每天的净资产"
          )}
          <a href="#history">查看历史记录 →</a>
        </div>
      ) : (
        <>
          <div className="ws-delta">
            <b className={delta < 0 ? "fall" : delta > 0 ? "rise" : ""}>
              {delta > 0 ? "+" : ""}
              {money(delta, 2)}
              {initial > 0 && ` (${delta > 0 ? "+" : ""}${((delta / initial) * 100).toFixed(2)}%)`}
            </b>
            <span>{hover === null ? "区间变动" : r.snapshot_date + " · " + money(r.total_cny, 2)}</span>
          </div>
          <div className="ws-graph">
            <div className="ws-ticks">
              {high === low ? (
                <span>{money(low, 2)}</span>
              ) : (
                [high, (high + low) / 2, low].map(
                  /* 纵轴仅采用展示缩写。 */ (n) => (
                    <span key={n}>
                      {Math.abs(n) >= 1000000 && high - low >= 100000
                        ? (n / 1000000).toFixed(2) + "万"
                        : money(n, 2)}
                    </span>
                  ),
                )
              )}
            </div>
            <div
              className="ws-plot"
              role="slider"
              aria-label="净资产快照"
              tabIndex={0}
              aria-valuemin={0}
              aria-valuemax={last}
              aria-valuenow={index}
              aria-valuetext={r.snapshot_date + " " + money(r.total_cny, 2)}
              onPointerMove={locate}
              onPointerDown={locate}
              onPointerLeave={
                /* 点按后保留读数，鼠标移出时复位。 */ (e) => {
                  if (e.pointerType === "mouse") reset();
                }
              }
              onPointerCancel={reset}
              onBlur={reset}
              onDoubleClick={reset}
              onKeyDown={
                /* 支持首尾、逐日与取消。 */ (e) => {
                  if (e.key === "Escape") return reset();
                  const next = (
                    { Home: 0, End: last, ArrowLeft: index - 1, ArrowRight: index + 1 } as Record<
                      string,
                      number
                    >
                  )[e.key];
                  if (next !== undefined) {
                    e.preventDefault();
                    setHover(Math.max(0, Math.min(last, next)));
                  }
                }
              }
            >
              <svg viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true">
                <defs>
                  <linearGradient id="ws-fill" x2="0" y2="1">
                    <stop stopColor="currentColor" stopOpacity=".2" />
                    <stop offset="1" stopColor="currentColor" stopOpacity="0" />
                  </linearGradient>
                  <clipPath id="ws-cursor">
                    <rect width={p.x} height="200" />
                  </clipPath>
                </defs>
                <path
                  d={path}
                  stroke="#ffffff4d"
                  fill="none"
                  strokeWidth="2"
                  vectorEffect="non-scaling-stroke"
                />
                <g clipPath="url(#ws-cursor)">
                  <path d={path + "V200H0Z"} fill="url(#ws-fill)" />
                  <path
                    d={path}
                    stroke="currentColor"
                    fill="none"
                    strokeWidth="2.4"
                    vectorEffect="non-scaling-stroke"
                    strokeLinejoin="round"
                  />
                </g>
              </svg>
              <i style={{ left: p.x / 10 + "%", top: p.y / 2 + "%" }} />
              {hover !== null && <div className="ws-guide" style={{ left: p.x / 10 + "%" }} />}
              <div className="ws-dates">
                <span>{rows[0].snapshot_date}</span>
                <span>{rows[last].snapshot_date}</span>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
