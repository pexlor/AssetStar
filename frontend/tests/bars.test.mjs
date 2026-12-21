import test from "node:test";
import assert from "node:assert/strict";
import { aggregate, averages, macd } from "../src/bars.ts";
const bars = ["2025-12-31", "2026-01-02", "2026-01-05"].map(
  /* 构造跨年除权样本。 */ (date, i) => ({
    date,
    open: 10 + i,
    close: 12 + i,
    high: 14 + i,
    low: 9 + i,
    volume: i === 2 ? null : 50,
    adjusted: i === 0 ? 6 : 12 + i,
  }),
);
test("跨年周先复权再合并，月线按自然月，缺量不填零", () => {
  const week = aggregate(bars, "周K", true);
  assert.equal(week.length, 2);
  assert.deepEqual(week[0], {
    date: "2026-01-02",
    open: 5,
    close: 13,
    high: 15,
    low: 4.5,
    adjusted: 13,
    volume: 100,
  });
  assert.equal(aggregate(bars, "月K", false)[1].volume, null);
  assert.deepEqual(aggregate(bars, "日K", false), bars);
});
test("均线和 MACD 从首个历史交易日递推", () => {
  assert.deepEqual(averages(bars, 2), [null, 12.5, 13.5]);
  assert.equal(macd(bars)[0].hist, 0);
  assert.ok(Math.abs(macd(bars)[1].hist - 1.6 * (2 / 13 - 2 / 27)) < 1e-10);
});
