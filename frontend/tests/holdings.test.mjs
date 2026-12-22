import test from "node:test";
import assert from "node:assert/strict";
import {groupHoldings} from "../src/holdings.ts";

// 使用跨账户样例验证汇总、命名及原记录隔离。
test("存款、公积金分币种合计，利率按市值加权", () => {
  const entries = ["CNY","CNY","USD","HKD","CNY","CNY"].map((currency,id)=>({
    id,currency,category:id<4?"deposit":"housing",amount:100,annual_rate:id,name:"账户余额"
  }));
  const rows=groupHoldings(entries,{CNY:"人民币",USD:"美元"},{});
  assert.deepEqual(rows.map(x=>x.name),["人民币存款","美元存款","港元存款","公积金"]);
  assert.equal(rows[0].annual_rate,0.5);
  assert.equal(rows[3].amount,200);
  assert.equal(entries[0].name,"账户余额");
});

// 证券只按同类代码合并，跨币种不能直接累加。
test("同代码持仓合并且去掉来源前缀",()=>{
  const a={id:1,category:"stock",name:"复星 谷歌C",code:"goog",quantity:2,amount:100,currency:"USD",annual_rate:0};
  const b={...a,id:2,name:"富途谷歌C",code:" GOOG ",currency:"CNY"};
  const rows=groupHoldings([a,b,{...a,id:3,category:"fund",name:"星财富｜纳指100ETF"}],{},{USD:7,CNY:1});
  assert.deepEqual(rows.map(x=>x.name),["谷歌C","纳指100ETF"]);
  assert.equal(rows[0].quantity,4);
  assert.equal(rows[0].amount,800);
  assert.equal(groupHoldings([a,b],{},{} )[0].missing,true);
});

// 账户前缀不应影响名称，证券本名中的相同文字需要保留。
test("证券名称保留公司本名，优先显示不带前缀的名称",()=>{
  const stock={category:"stock",amount:100,currency:"CNY",annual_rate:0};
  const entries=["复星医药","富途控股","券商甲谷歌C","谷歌C"].map(
    /* 后两笔为同一证券。 */ (name,id)=>({...stock,name,id,code:String(Math.min(id,2))}));
  assert.deepEqual(groupHoldings(entries,{},{}).map(x=>x.name),["复星医药","富途控股","谷歌C"]);
});

// 验证负债独立展示，不与同类或同代码记录合并，也不沿用行情年化。
test("负债按记录独立分组并保留原始名称",()=>{
  const loan={category:"liability",name:"房贷",code:null,quantity:null,amount:100,currency:"CNY",annual_rate:12,liveQuote:{price:1,date:"2026-10-01"}};
  const rows=groupHoldings(
    [loan,{...loan,id:2,name:"消费贷"},{...loan,id:3,name:"美元贷款",currency:"USD"}],
    {CNY:"人民币",USD:"美元"},
    {CNY:1,USD:7},
  );
  assert.deepEqual(rows.map(x=>[x.name,x.amount,x.annual_rate]),[["房贷",100,0],["消费贷",100,0],["美元贷款",100,0]]);
  assert.equal(rows[0].liveQuote,undefined);
});
