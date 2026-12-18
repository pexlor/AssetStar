import test from "node:test";
import assert from "node:assert/strict";
import { pollQuotes, valueHolding } from "../src/live-quotes.ts";
import { calculatePortfolio } from "../src/portfolio.ts";

// 模拟连续报价、短暂故障和恢复，验证人民币总额与轮询周期。
test("每三秒重新估值，失败沿用上次价格，停止后不再请求", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const stock = { category: "stock", quantity: 1.5, amount: 100, currency: "USD", annual_rate: 0 };
  const cash = { category: "deposit", amount: 500, currency: "CNY", annual_rate: 0 };
  const prices = [10, 12, null, 14];
  // 每次读取都返回不同的上游结果。
  const request = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/market/quotes");
    assert.equal(options.cache, "no-store");
    const price = prices.shift();
    if (!price) throw new Error("行情暂不可用");
    return Response.json({ A: { price, currency: "USD" } });
  });
  let last;
  const totals = [];
  // 按界面的方式保留有效报价并汇总。
  const stop = pollQuotes(latest => {
    last = latest.A ?? last;
    totals.push(calculatePortfolio([valueHolding(stock, last), cash], { USD: 7, CNY: 1 }, 0).total);
  }, assert.fail);
  t.after(stop);
  for (const expected of [11000, 13100, 13100, 15200]) {
    await new Promise(setImmediate);
    assert.equal(totals.at(-1), expected);
    t.mock.timers.tick(2999);
    assert.equal(request.mock.callCount(), totals.length);
    if (totals.length === 4) stop();
    t.mock.timers.tick(1);
  }
  assert.equal(request.mock.callCount(), 4);
  assert.equal(stock.amount, 100);
  assert.equal(valueHolding(stock), stock);
  assert.equal(valueHolding(cash, last), cash);
});
