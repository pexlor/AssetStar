// RatePoint 保存实际记录日与每单位外币的人民币价格。
export type RatePoint = { date: string; rate: number };

// fxWindow 以最新记录为终点，月末回退到目标月份的最后一天。
export function fxWindow(points: RatePoint[], months: number) {
  if (!months || !points.length) return points;
  const end = new Date(points[points.length - 1].date);
  const month = end.getUTCMonth() - months,
    year = end.getUTCFullYear();
  const day = Math.min(
    end.getUTCDate(),
    new Date(Date.UTC(year, month + 1, 0)).getUTCDate(),
  );
  const start = new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
  return points.filter(/* 不补造缺失日期。 */ (p) => p.date >= start);
}
