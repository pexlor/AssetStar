import test from "node:test";
import assert from "node:assert/strict";
import { dueItems,ledgerDate } from "../src/terms.ts";

test("按北京时间跨年并区分已过、今天、30 天边界及未填日期", /* 验证提醒排序和自然日差。 */ ()=>{
  const today=ledgerDate(new Date("2026-12-31T16:00:00Z"));
  assert.equal(today,"2027-01-01");
  const rows=dueItems([
    {category:"deposit"}, {category:"deposit",due_date:"2027-02-01"},
    {category:"stock"}, {category:"liability",due_date:today},
    {category:"deposit",due_date:"2027-01-31"}, {category:"deposit",due_date:"2026-12-31"}
  ],today);
  assert.deepEqual(rows.map(/* 提取剩余天数。 */ x=>x.days),[-1,0,30,31,Infinity]);
  assert.equal(rows[1].label,"今天还款");
  assert.equal(rows[0].label,"已到期 1 天");
});
