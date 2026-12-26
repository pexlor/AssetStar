import test from "node:test";
import assert from "node:assert/strict";
import { quoteView } from "../src/quote-view.ts";

const tape = {
  currency: "CNY",
  points: [
    { date: "2026-06-04", price: 8 },
    { date: "2026-06-05", price: 9 },
    { date: "2026-06-08", price: 10 },
    { date: "2026-06-09", price: 15 },
  ],
};

test(
  "行情比较排除同日收盘和未来日期，末点采用当前报价",
  /* 校验日期与变化方向。 */ () => {
    const view = quoteView(tape, 9, "2026-06-09", "CNY");
    assert.equal(view.reference, "2026-06-08");
    assert.equal(view.change, -1);
    assert.equal(view.rate, -10);
    assert.equal(view.line.split(" ").length, 4);
    assert.equal(quoteView(tape, 9, "2026-06-08", "CNY").rate, 0);
  },
);

test(
  "币种不同、无报价或缺少更早快照时不展示涨跌",
  /* 不用零值代替缺失的历史数据。 */ () => {
    assert.equal(quoteView(tape, 9, "2026-06-09", "USD"), undefined);
    assert.equal(quoteView(tape, 0, "2026-06-09", "CNY"), undefined);
    assert.equal(quoteView(tape, 8, "2026-06-04", "CNY"), undefined);
    assert.equal(quoteView(undefined, 8, "2026-06-04", "CNY"), undefined);
  },
);

test(
  "短历史隐藏迷你图，平盘保持水平",
  /* 检查小样本和零极差。 */ () => {
    assert.equal(quoteView(tape, 10, "2026-06-05", "CNY").line, "");
    const flat = { ...tape, points: tape.points.map(/* 构造平盘。 */ (r) => ({ ...r, price: 10 })) };
    const chart = quoteView(flat, 10, "2026-06-10", "CNY");
    assert.ok(chart.line.split(" ").every(/* 纵轴在中点。 */ (s) => s.endsWith(",16")));
  },
);

import { priceReference, formatChange } from "../src/market-cache.ts";

test(
  "缺少完整日线时用同币种基准展示涨跌，历史到达后保留迷你图",
  /* 模拟周末后首次报价。 */ () => {
    const base = priceReference("2026-06-12", "CNY", [
      { date: "2026-06-12", price: 12, currency: "CNY" },
      { date: "2026-06-11", price: 14, currency: "USD" },
      { date: "2026-06-10", price: 10, currency: "CNY" },
    ]);
    const first = quoteView(undefined, 12, "2026-06-12", "CNY", base);
    assert.equal(first.change, 2);
    assert.equal(first.line, "");
    assert.equal(formatChange(first.price, first.previous).text, "+20.00%");
    const loaded = quoteView(tape, 12, "2026-06-12", "CNY", base);
    assert.equal(loaded.reference, first.reference);
    assert.equal(loaded.rate, first.rate);
    assert.equal(loaded.line.split(" ").length, 6);
  },
);

test(
  "较新日线更新基准且相同交易日不重复绘制",
  /* 对照缓存刷新前后。 */ () => {
    const earlier = quoteView(tape, 12, "2026-06-10", "CNY", { date: "2026-06-08", price: 10 });
    assert.equal(earlier.change, -3);
    const corrected = quoteView(tape, 12, "2026-06-10", "CNY", { date: "2026-06-09", price: 12 });
    assert.equal(corrected.line.split(" ").length, 5);
    assert.equal(corrected.change, 0);
    assert.equal(tape.points.at(-1).price, 15);
  },
);
