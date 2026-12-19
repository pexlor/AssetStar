import test from "node:test";
import assert from "node:assert/strict";
import { bonusLabel } from "../src/income.ts";

// 即使前两期不再显示，最后一期也应保留全年期次。
test("跨年分期按奖金所属年度和完整计划编号", () => {
  const event = { earning_year: 2026, date: "2027-04-10" };
  const parts = [{date:"2026-12-25"}, {date:"2027-02-10"}, {date:event.date}];
  assert.equal(bonusLabel(event, [{ year: 2026, parts }]), "2026 年终奖 · 第 3/3 期");
  assert.equal(bonusLabel(event, [{ year: 2026, parts: [parts[2]] }]), "2026 年终奖");
  assert.equal(bonusLabel(event), "2026 年终奖");
});
