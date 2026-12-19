// 历史曲线中按日期排列的快照坐标。
type Point = { x: number; y: number };

// 用相邻高度差的调和平均值确定切线，在峰谷处置平，避免曲线超出实际资产范围。
export function historyPath(points: Point[]) {
  if (!points.length) return "";
  const tangents = points.map(/* 计算每个快照跨一个横向间隔的切线高度变化。 */ ({ y }, i) => {
    const before = y - (points[i - 1]?.y ?? y);
    const after = (points[i + 1]?.y ?? y) - y;
    if (i === 0) return after;
    if (i === points.length - 1) return before;
    return before * after > 0 ? 2 * before * after / (before + after) : 0;
  });
  let path = `M${points[0].x},${points[0].y}`;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const dx = (b.x - a.x) / 3;
    path += ` C${a.x + dx},${a.y + tangents[i - 1] / 3} ${b.x - dx},${b.y - tangents[i] / 3} ${b.x},${b.y}`;
  }
  return path;
}

// 按实际横坐标查找最近的快照，允许相邻日期间有空缺。
export function nearestHistoryIndex(x: number, points: Point[]) {
  let left = 0, right = points.length - 1;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (x < (points[middle].x + points[middle + 1].x) / 2) right = middle;
    else left = middle + 1;
  }
  return left;
}

// recentWeek 返回上海今天和前六个自然日，使用日期运算避免浏览器时区影响。
export function recentWeek(now = new Date()) {
  const to = now.toLocaleDateString("sv-SE", {timeZone:"Asia/Shanghai"});
  const start = new Date(to);
  start.setUTCDate(start.getUTCDate() - 6);
  return {from:start.toISOString().slice(0,10),to};
}
