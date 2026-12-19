// 历史曲线中等距排列的快照坐标。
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

// 将指针在绘图区内的横向比例映射到最近的快照，左右留白对应首尾记录。
export function nearestHistoryIndex(fraction: number, count: number) {
  return Math.round(Math.max(0, Math.min(1, fraction)) * (count - 1));
}
