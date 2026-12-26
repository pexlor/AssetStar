// 仅保存列表需要的最近观测值，完整图表仍按需获取。
export type Tape = { currency: string; points: { date: string; price: number }[] };
// 以原币未复权价格比较最近一笔更早的收盘或汇率，返回基准日期供界面明示。
export function quoteView(tape: Tape | undefined, price: number, date: string, currency: string) {
  if (!tape || !currency || currency !== tape.currency || !date || !(price > 0)) return;
  const past = tape.points.filter(/* 不混用同日和未来报价。 */ (p) => p.date < date && p.price > 0);
  const previous = past.at(-1);
  if (!previous) return;
  const change = price - previous.price;
  const values = [...past.slice(-19).map(/* 提取历史原价。 */ (p) => p.price), price];
  const lo = Math.min(...values),
    hi = Math.max(...values);
  const line =
    values.length < 4
      ? ""
      : values
          .map(
            /* 平盘保持水平，不绘制虚构波动。 */ (v, i) =>
              `${(i * 100) / (values.length - 1)},${hi === lo ? 16 : 29 - ((v - lo) * 26) / (hi - lo)}`,
          )
          .join(" ");
  return { change, rate: (change / previous.price) * 100, reference: previous.date, line };
}
