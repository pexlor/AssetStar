import assert from "node:assert/strict";
import test from "node:test";
import { historyPath, nearestHistoryIndex, recentWeek } from "../src/history-chart.ts";

// 验证曲线穿过全部快照，平段和峰谷之间没有额外波动。
test("历史曲线经过每个快照且控制点保持在相邻金额范围内", () => {
  const heights = [10, 10, 11, 90, 20, 18, 18, 22];
  const path = historyPath(heights.map(/* 生成等距测试坐标。 */ (y, x) => ({ x, y })));
  const [start, ...segments] = path.split(" C");
  assert.equal(start, "M0,10");
  assert.equal(segments.length, heights.length - 1);
  segments.forEach(/* 检查各段终点和两个控制点。 */ (segment, i) => {
    const [, first, , second, x, y] = segment.split(/[ ,]/).map(Number);
    assert.equal(x, i + 1);
    assert.equal(y, heights[i + 1]);
    for (const value of [first, second]) {
      assert.ok(value >= Math.min(heights[i], y) && value <= Math.max(heights[i], y));
    }
  });
});

// 验证留白、相邻日期的选择及长历史中间的快照。
test("悬停选择最近的历史记录并限制在首尾日期内", () => {
  const year = Array.from({length:365}, /* 生成全年横坐标。 */ (_,i)=>({x:i/364,y:0}));
  const pair = [year[0],year[364]];
  assert.equal(nearestHistoryIndex(-0.05, year), 0);
  assert.equal(nearestHistoryIndex(1.05, year), 364);
  assert.equal(nearestHistoryIndex(0.49, pair), 0);
  assert.equal(nearestHistoryIndex(0.51, pair), 1);
  for (let i = 0; i < 365; i++) {
    assert.equal(nearestHistoryIndex(i / 364, year), i);
  }
});

// 验证跨年和上海午夜边界，区间首尾均计入七天。
test("默认历史区间按上海自然日计算",()=>{
  assert.deepEqual(recentWeek(new Date("2026-12-31T16:00:00Z")),{from:"2026-12-26",to:"2027-01-01"});
  assert.deepEqual(recentWeek(new Date("2026-12-31T15:59:59Z")),{from:"2026-12-25",to:"2026-12-31"});
});

// 缺失日期不应导致悬停跳到距离更远的数据。
test("历史悬停匹配实际日期间距",()=>{
  const points=[{x:0,y:0},{x:10,y:1},{x:60,y:2}];
  assert.equal(nearestHistoryIndex(8,points),1);
  assert.equal(nearestHistoryIndex(36,points),2);
});
