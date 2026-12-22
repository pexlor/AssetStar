import test from "node:test";
import assert from "node:assert/strict";
import { groupAccounts, changeItem, minorInput } from "../src/accounts.ts";

// 验证待分配只计一次，同一证券可以存在两个账户，缺汇率不显示完整金额。
test("按归属汇总保留空账户和待分配，忽略归档账户", () => {
  const accounts = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4, archive: true }];
  const result = groupAccounts(accounts, [
    { account_id: 0, cny: 100 },
    { account_id: 1, cny: 45, code: "ABC" },
    { account_id: 1, cny: null },
    { account_id: 2, cny: 78, code: "ABC" },
  ]);
  assert.deepEqual(
    result.map(/* 对比归属、余额和完整性。 */ (g) => [g.id, g.total, g.complete]),
    [
      [1, 45, false],
      [2, 78, true],
      [3, 0, true],
      [0, 100, true],
    ],
  );
});

// 验证账户小计直接汇总后端带符号金额，负债以负值参与合计。
test("账户小计按带符号金额汇总负债", () => {
  const result = groupAccounts(
    [{ id: 1 }, { id: 2 }],
    [
      { account_id: 1, cny: 1000 },
      { account_id: 1, cny: -250 },
      { account_id: 2, cny: -300 },
    ],
  );
  assert.deepEqual(
    result.map(/* 对比账户与待分配小计。 */ (g) => [g.id, g.total, g.complete]),
    [
      [1, 750, true],
      [2, -300, true],
      [0, 0, true],
    ],
  );
});
// 验证核对请求包含资产、归属、观测版本，准确处理小数和零值。
test("核对保留版本和精确分值，拒绝多余小数", () => {
  assert.deepEqual(changeItem({ id: 2, version: 5, link_id: 10, observation: { id: 3 } }), {
    id: 2,
    version: 5,
    link_id: 10,
    observation_id: 3,
  });
  assert.equal(minorInput("1.01"), 101);
  assert.equal(minorInput("0"), 0);
  assert.equal(minorInput("104680.1"), 10468010);
  for (const amount of ["-1", "2.345", "1e10", "", "90071992547409.92"])
    assert.throws(/* 非法金额应报错。 */ () => minorInput(amount));
});
