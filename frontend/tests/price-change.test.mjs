import test from "node:test";
import assert from "node:assert/strict";
import { priceChange } from "../src/market-cache.ts";

const refs = [
  { date: "2026-12-14", price: 110, currency: "USD" },
  { date: "2026-12-11", price: 100, currency: "USD" },
];

// 验证同日、跨周末和实时跨日的比较基准。
test("报价涨跌幅随报价日期切换并保留两位小数", () => {
  assert.deepEqual(priceChange(110, "2026-12-14", "USD", refs), { date: "2026-12-11", text: "+10.00%", direction: "up" });
  assert.equal(priceChange(100, "2026-12-15", "USD", refs).text, "-9.09%");
  assert.equal(priceChange(110, "2026-12-15", "USD", refs).text, "0.00%");
});

// 避免无价格、币种不一致或历史不足时显示虚假的持平。
test("缺少有效基准时不显示涨跌幅", () => {
  assert.equal(priceChange(0, "2026-12-15", "USD", refs), undefined);
  assert.equal(priceChange(100, "2026-12-15", "CNY", refs), undefined);
  assert.equal(priceChange(100, "2026-12-11", "USD", refs), undefined);
});
