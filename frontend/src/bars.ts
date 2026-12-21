// Bar 使用交易所日期，未知成交量保留为空。
export type Bar = {
  date: string;
  open: number;
  close: number;
  high: number;
  low: number;
  volume: number | null;
  adjusted: number;
};
export type Period = "日K" | "周K" | "月K";

// bucket 用周一的日期划分交易周，跨年时也保持同一周。
function bucket(date: string, period: Period) {
  if (period === "月K") return date.slice(0, 7);
  if (period === "日K") return date;
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

// aggregate 先按每日复权因子换算四价，再取首开、末收、区间极值和成交量之和。
export function aggregate(rows: Bar[], period: Period, adjust: boolean) {
  const result: Bar[] = [];
  let last = "";
  for (const row of rows) {
    const k = adjust ? row.adjusted / row.close : 1;
    const key = bucket(row.date, period);
    const prev = result.at(-1);
    if (!prev || last !== key) {
      result.push({
        ...row,
        open: row.open * k,
        close: row.close * k,
        high: row.high * k,
        low: row.low * k,
      });
    } else {
      prev.date = row.date;
      prev.close = row.close * k;
      prev.adjusted = row.adjusted;
      prev.high = Math.max(prev.high, row.high * k);
      prev.low = Math.min(prev.low, row.low * k);
      prev.volume =
        prev.volume === null || row.volume === null
          ? null
          : prev.volume + row.volume;
    }
    last = key;
  }
  return result;
}

// averages 在全部可用历史上计算均线，窗口不足时不绘制。
export function averages(rows: Bar[], n: number) {
  let sum = 0;
  return rows.map(
    /* 维护滑动窗口。 */ (b, i) => {
      sum += b.close - (rows[i - n]?.close ?? 0);
      return i + 1 < n ? null : sum / n;
    },
  );
}

// macd 使用 12、26 周期指数均线和 9 周期信号线，柱值为差值的两倍。
export function macd(rows: Bar[]) {
  let fast = rows[0]?.close ?? 0,
    slow = fast,
    dea = 0;
  return rows.map(
    /* 递推当前周期。 */ ({ close }) => {
      fast += ((close - fast) * 2) / 13;
      slow += ((close - slow) * 2) / 27;
      const dif = fast - slow;
      dea += ((dif - dea) * 2) / 10;
      return { dif, dea, hist: 2 * (dif - dea) };
    },
  );
}
