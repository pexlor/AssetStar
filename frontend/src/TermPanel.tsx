import { useEffect, useState, type FormEvent } from "react";
import type { Asset } from "./Dashboard";
import { minorInput } from "./accounts";
import { mutationHeaders } from "./mutations";
import { dueItems, ledgerDate } from "./terms";
import "./terms.css";

// amount 按原币显示，保留账本精度。
function amount(a: Asset, value = a.amount) {
  return a.currency + " " + (value / 100).toLocaleString("zh-CN", {minimumFractionDigits: 2, maximumFractionDigits: 2});
}

// Terms 展示逐笔到期信息，首页只提示三十天内及已过期记录。
export function Terms({assets, overview, edit}: {assets: Asset[], overview: boolean, edit: (a: Asset)=>void}) {
  const [today,setToday] = useState(/* 用账本日历初始化。 */ () => ledgerDate());
  useEffect(/* 跨午夜后重新计算天数。 */ () => {
    const timer = setInterval(/* 更新当前日期。 */ () => setToday(ledgerDate()), 60000);
    return /* 页面退出时取消计时。 */ () => clearInterval(timer);
  }, []);
  const rows = dueItems(assets,today);
  const upcoming = rows.filter(/* 包含今天及之前未处理的记录。 */ x => x.days <= 30);
  if (!(overview ? upcoming : rows).length) return null;
  return <details className="terms" open={overview}>
    <summary>存款到期与还款 <span>已到期或近 30 天 · {upcoming.length} 笔</span></summary>
    <div className="terms-list">{(overview ? upcoming : rows).map(/* 按原始资产编号打开，不合并同币种存款。 */ ({asset:a,days,label}) =>
      <button key={a.id} type="button" onClick={/* 打开单笔详情。 */ ()=>edit(a)}>
        <span><b>{a.name}</b><small>{a.category==="deposit" ? "存款" : "负债余额"} · {amount(a)} · #{a.id}</small></span>
        <span><b className={days<=0?"negative":""}>{label}</b><small>{a.due_date || "设置日期"} ›</small></span>
      </button>)}</div>
  </details>;
}

// TermFields 新增与编辑共用的日期和年利率字段。
export function TermFields({category, asset}: {category: Asset["category"],asset?:Asset}) {
  if (category!=="deposit" && category!=="liability") return null;
  const debt = category==="liability";
  return <>
    <label><span>{debt?"下次还款日":"存款到期日"}（可选）</span>
      <input type="date" name="due_date" min="0001-01-01" max="9999-12-31" defaultValue={asset?.due_date || ""}/>
      <small>{debt?"仅提醒，不自动扣款。":"续存请更新日期和利率，转活期请清空日期并修改利率。利息到账后请更新余额。"}</small>
    </label>
    <label><span>{debt?"借款年利率":"存款年利率"}（%）</span>
      <input type="number" name={debt?"debt_rate":"annualRate"} min="0" max="1000" step="any" required defaultValue={debt?asset?.debt_rate??0:asset?.annual_rate} placeholder="2.60"/>
      {debt && <small>仅记录借款成本，不自动计息。</small>}
    </label>
  </>;
}

// RepayForm 将本金与利息分别输入，提交前核对扣款来源及还款后的余额。
export function RepayForm({debt,assets,onDone,onLogout}: {debt:Asset,assets:Asset[],onDone:(rows:Asset[])=>void,onLogout:()=>void}) {
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [principal,setPrincipal] = useState("");
  const deposits = assets.filter(/* 同币种余额可直接扣款。 */ a=>a.category==="deposit" && a.currency===debt.currency);
  const full = Math.round(Number(principal)*100)===debt.amount;
  // submit 确认本次实际支付，版本冲突时保留输入。
  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if(busy)return;
    const form=new FormData(e.currentTarget);
    setError("");
    try {
      const paid=minorInput(principal), interest=minorInput(String(form.get("interest") || "0"));
      const source=deposits.find(/* 找到付款存款及其版本。 */ a=>a.id===Number(form.get("source")));
      if(!paid || paid>debt.amount)throw new Error("请核对还款本金");
      if(source && paid+interest>source.amount)throw new Error("付款存款余额不足");
      if(!source && form.get("source")!=="external")throw new Error("请重新选择付款来源");
      const next=String(form.get("next_date")||"");
      const message=source ? source.name+" 扣款 "+amount(debt,paid+interest)+"，"+(source.amount===paid+interest?"余额归零并归档":"剩余 "+amount(source,source.amount-paid-interest)) : "账本外付款 "+amount(debt,paid+interest)+"，账内存款不变";
      if(!window.confirm(message+"。\n"+debt.name+" "+(full?"结清并归档":"剩余 "+amount(debt,debt.amount-paid)+"，下次还款日"+(next||"未设置"))+"。确认登记？"))return;
      setBusy(true);
      const response=await fetch("/api/repayments",{method:"POST",headers:mutationHeaders(),body:JSON.stringify({
        id:debt.id,version:debt.version,principal:paid,interest,deposit_id:source?.id??0,deposit_version:source?.version??0,next_date:next,
      })});
      if(response.status===401)return onLogout();
      const data=await response.json();
      if(!response.ok)throw new Error(data.error||"还款登记失败");
      onDone(data.after);
    }catch(err){setError(err instanceof Error?err.message:"还款登记失败")}
    finally{setBusy(false)}
  }
  return <details className="repay"><summary>登记还款 · {amount(debt)} 待还</summary>
    <form className="asset-edit-form" onSubmit={submit}>
      <label><span>付款来源</span><select name="source" required defaultValue="">
        <option disabled value="">请选择</option>
        {deposits.map(/* 区分同名存款。 */ a=><option key={a.id} value={a.id}>{a.name} · #{a.id} · {amount(a)}{a.due_date?" · 到期 "+a.due_date:""}</option>)}
        <option value="external">账本外资金（不扣存款）</option>
      </select></label>
      <label><span>偿还本金（{debt.currency}）</span><input type="number" required min="0.01" max={(debt.amount/100).toFixed(2)} step="0.01" value={principal} onChange={/* 同步是否结清。 */ e=>setPrincipal(e.target.value)}/></label>
      <button type="button" className="secondary-button" onClick={/* 按剩余本金填满。 */ ()=>setPrincipal((debt.amount/100).toFixed(2))}>填入全部本金</button>
      <label><span>实付利息（{debt.currency}）</span><input name="interest" type="number" min="0" step="0.01" defaultValue="0"/></label>
      {!full && <label><span>更新下次还款日（留空清除提醒）</span><input name="next_date" type="date" min="0001-01-01" max="9999-12-31"/></label>}
      <small>仅登记已发生的还款。还清后自动归档，最近一次可在账户变更记录中撤销。</small>
      {error && <small className="negative" role="alert">{error}</small>}
      <button className="save-edit-button" disabled={busy}>{busy?"正在登记…":"核对并登记"}</button>
    </form>
  </details>;
}
