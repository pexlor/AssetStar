import test from "node:test";
import assert from "node:assert/strict";
import { balances, categories, progress, parseInput } from "../src/freedom-math.ts";

const plan = {
  monthly: 1000000,
  essential: 600000,
  rate: 400,
  invest: ["stock", "deposit"],
  liquid: ["deposit"],
};
const assets = [
  { category: "deposit", amount: 36000000, currency: "CNY" },
  { category: "stock", amount: 13000000, currency: "USD" },
  { category: "fixed", amount: 999999999, currency: "CNY" },
];

// 验证按各自范围折算外币和完整月份。
test("财务自由目标与应急金独立核算", () => {
  const result = progress(plan, balances(assets, { CNY: 1, USD: 8 }));
  assert.equal(result.target, 300000000);
  assert.equal(result.gap, 160000000);
  assert.equal(result.ratio.toFixed(2), "46.67");
  assert.equal(result.months, 60);
});
// 验证汇率缺失不会让未涉及外币的结果不可用。
test("缺少汇率时阻止不完整汇总", () => {
  const result = progress(plan, balances(assets, { CNY: 1 }));
  assert.equal(result.ratio, null);
  assert.equal(result.months, 60);
});
// 验证超过目标、空范围和边界输入。
test("超过目标保留真实比例，拒绝无效支出", () => {
  const result = progress(
    { ...plan, monthly: 100000, essential: 100000, liquid: [] },
    balances(assets, { CNY: 1, USD: 8 }),
  );
  assert.ok(result.ratio > 100);
  assert.equal(result.months, 0);
  for (const input of ["", "0", "-1", "1.111", "100.01", "NaN"])
    assert.equal(parseInput(input, 10000), 0);
  assert.equal(parseInput("3.55", 10000), 355);
});

// 验证负债自动从两项结果中扣除，且负债类别不出现在可勾选类别中。
test("负债自动扣减财务自由结果且不可勾选", () => {
  const withLiability = [
    ...assets,
    { category: "liability", amount: 5000000, currency: "CNY" },
  ];
  const result = progress(plan, balances(withLiability, { CNY: 1, USD: 8 }));
  assert.equal(result.invested, 135000000);
  assert.equal(result.cash, 31000000);
  assert.equal(result.ratio.toFixed(2), "45.00");
  assert.equal(result.months, 51);
  assert.equal(categories.includes("liability"), false);
});

// 验证外币负债缺少汇率时两项结果保持未知，不按零负债误算。
test("外币负债缺少汇率时结果未知", () => {
  const result = progress(
    plan,
    balances(
      [...assets, { category: "liability", amount: 1000, currency: "USD" }],
      { CNY: 1 },
    ),
  );
  assert.equal(result.invested, null);
  assert.equal(result.cash, null);
  assert.equal(result.ratio, null);
  assert.equal(result.months, null);
});
