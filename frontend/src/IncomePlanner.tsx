// 收入计划编辑界面：维护工资、年终奖、期权授予、归属与变现安排。

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Receipt } from './salary';
import { bonusPayments, generateBatches, nextBonus, type BonusSettings, type IncomeSettings, type IncomeInput, type OptionGrant, type OptionBatch } from './income';

// amountText 将主货币单位金额格式化为指定币种的中文金额文本。
const amountText = (n: number, currency = 'CNY') => new Intl.NumberFormat('zh-CN', { style: 'currency', currency, maximumFractionDigits: 2 }).format(n);

// GrantEditor 编辑单份期权授予的数量、价格、税率以及逐批归属和变现安排。
function GrantEditor({ grant, onChange }: /* 定义单份授予编辑器的数据与修改回调。 */ { grant: OptionGrant; onChange: (g: OptionGrant) => void }) {
  const [firstDate, setFirstDate] = useState(grant.batches[0]?.vestDate ?? '');
  const [periods, setPeriods] = useState(4);
  const [interval, setInterval] = useState(12);
  const [percent, setPercent] = useState(25);
  // patch 将修改字段合并到当前期权授予，并通知上层保存草稿。
  const patch = (values: Partial<OptionGrant>) => onChange({ ...grant, ...values });
  // batch 更新指定归属批次的字段，同时保留其余批次。
  const batch = (index: number, values: Partial<OptionBatch>) => patch({ batches: grant.batches.map(/* 仅合并指定索引的修改，保留其他授予或批次。 */ (b, i) => i === index ? { ...b, ...values } : b) });
  const assigned = grant.batches.reduce(/* 累计归属批次数量，用于校验授予总量。 */ (sum, b) => sum + b.quantity, 0);
  const netPerShare = Math.max(0, grant.marketPrice - grant.strikePrice) * (1 - grant.taxRate / 100);
  const held = grant.batches.filter(/* 筛选暂不变现的期权归属批次。 */ b => b.cashMode === 'hold').reduce(/* 累计归属批次数量，用于校验授予总量。 */ (sum, b) => sum + b.quantity, 0);
  return <fieldset className="option-grant">
    <legend>{grant.name || '新期权授予'}</legend>
    <div className="planner-grid">
      <label>授予名称<input required value={grant.name} maxLength={120} onChange={/* 更新期权草稿中的名称。 */ e => patch({ name: e.target.value })} placeholder="例如：2026 年入职期权" /></label>
      <label>币种<select value={grant.currency} onChange={/* 更新期权草稿中的币种。 */ e => patch({ currency: e.target.value })}>{['CNY','USD','HKD','EUR','JPY','GBP','SGD','AUD','CAD','CHF'].map(/* 为币种或资产类别渲染下拉选项。 */ c => <option key={c}>{c}</option>)}</select></label>
      <label>授予总数量<input required type="number" min="0.000001" max="1000000000" step="any" value={grant.quantity} onChange={/* 更新期权草稿中的数量。 */ e => patch({ quantity: Number(e.target.value) })} /></label>
      <label>每份行权价<input required type="number" min="0" max="1000000000" step="any" value={grant.strikePrice} onChange={/* 更新期权草稿中的行权价。 */ e => patch({ strikePrice: Number(e.target.value) })} /></label>
      <label>每份预估股价<input required type="number" min="0" max="1000000000" step="any" value={grant.marketPrice} onChange={/* 更新期权草稿中的预估股价。 */ e => patch({ marketPrice: Number(e.target.value) })} /></label>
      <label>预估税率（%）<input required type="number" min="0" max="100" step="any" value={grant.taxRate} onChange={/* 更新期权草稿中的预估税率。 */ e => patch({ taxRate: Number(e.target.value) })} /></label>
    </div>
    <p className="planner-help">净收入 = 数量 × max（预估股价 − 行权价，0）×（1 − 税率）。金额以所选币种填写。</p>
    <details className="schedule-generator">
      <summary>生成分期归属计划</summary>
      <div className="planner-grid">
        <label>首次归属日期<input type="date" value={firstDate} onChange={/* 更新首次归属日期。 */ e => setFirstDate(e.target.value)} /></label>
        <label>总期数<input type="number" min="1" max="1200" value={periods} onChange={/* 更新归属期数。 */ e => setPeriods(Number(e.target.value))} /></label>
        <label>归属间隔<select value={interval} onChange={/* 更新归属间隔月数。 */ e => setInterval(Number(e.target.value))}><option value={12}>每年</option><option value={3}>每季度</option><option value={1}>每月</option></select></label>
        <label>首期归属比例（%）<input type="number" min="0.000001" max="100" step="any" value={percent} onChange={/* 更新首期归属比例。 */ e => setPercent(Number(e.target.value))} /></label>
      </div>
      <button type="button" disabled={!firstDate || !Number.isInteger(periods) || periods < 1 || periods > 1200 || grant.quantity <= 0 || (periods > 1 && (percent <= 0 || percent >= 100))} onClick={/* 按归属生成器参数替换当前授予的全部归属批次。 */ () => { if (!grant.batches.length || window.confirm('替换已有归属明细？保存前可以取消本次编辑。')) patch({ batches: generateBatches(grant.quantity, firstDate, periods, interval, percent) }); }}>{grant.batches.length ? '替换归属明细' : '生成归属明细'}</button>
      <p className="planner-help">首期可设置集中归属比例，剩余数量均分到后续各期。生成后仍可逐笔调整。</p>
    </details>
    <div className="option-batches">{grant.batches.map(/* 更新期权草稿中的归属日期。 */ (b, index) => <div className="option-batch" key={index}>
      <label>归属日期<input required type="date" value={b.vestDate} onChange={/* 更新期权草稿中的归属日期。 */ e => batch(index, { vestDate: e.target.value })} /></label>
      <label>归属数量<input required type="number" min="0.000001" step="any" value={b.quantity} onChange={/* 更新期权草稿中的数量。 */ e => batch(index, { quantity: Number(e.target.value) })} /></label>
      <label>变现安排<select value={b.cashMode} onChange={/* 更新期权草稿中的变现方式。 */ e => batch(index, { cashMode: e.target.value as OptionBatch['cashMode'] })}><option value="immediate">归属即变现</option><option value="date">指定变现日期</option><option value="hold">暂不变现</option></select></label>
      {b.cashMode === 'date' && <label>变现日期<input required type="date" min={b.vestDate} value={b.cashDate} onChange={/* 更新期权草稿中的变现日期。 */ e => batch(index, { cashDate: e.target.value })} /></label>}
      <span className="batch-net">预计净额 {amountText(b.quantity * netPerShare, grant.currency)}</span>
      <button type="button" className="planner-remove" onClick={/* 移除指定的期权归属批次。 */ () => patch({ batches: grant.batches.filter(/* 排除指定索引的授予或归属批次。 */ (_, i) => i !== index) })}>删除此期</button>
    </div>)}</div>
    <p className={assigned > grant.quantity + 1e-6 ? 'planner-error' : 'planner-help'}>已安排 {Number(assigned.toFixed(6))} / {grant.quantity} 份 · 未安排 {Number((grant.quantity - assigned).toFixed(6))} 份 · 暂不变现 {held} 份</p>
    <div className="planner-actions"><button type="button" onClick={/* 为当前期权授予追加一个待编辑的归属批次。 */ () => patch({ batches: [...grant.batches, { vestDate: '', quantity: Math.max(0, grant.quantity - assigned), cashMode: 'immediate', cashDate: '' }] })}>添加归属批次</button></div>
  </fieldset>;
}

// PlannerProps 包含已保存的收入、提交状态与局部更新回调。
type PlannerProps = {
  receipts?: Record<string,Receipt>;
  savingsOnly?: boolean;
  startDate: string;
  income: IncomeSettings;
  saving: boolean;
  onSave: (input: IncomeInput) => Promise<void>;
};

// Editor 用数组下标定位单份授予，末尾下标代表新增。
type Editor = 'savings' | 'bonus' | number;

// IncomeEditor 仅在打开时创建单项草稿，提交成功或取消后丢弃。
function IncomeEditor({ startDate, income, saving, onSave, editor, onClose }: PlannerProps & {
  editor: Editor;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState('');
  const original = typeof editor === 'number' ? income.options[editor] : undefined;
  const [grant, setGrant] = useState<OptionGrant>(original ? {...original, batches:original.batches ?? []} : {
    name: '', currency: 'CNY', quantity: 100, strikePrice: 0, marketPrice: 0, taxRate: 0, batches: [],
  });
  const [bonus, setBonus] = useState(income.annual_bonus ? String(income.annual_bonus / 100) : '');
  const [settings, setSettings] = useState<BonusSettings>(income.bonus_settings?.mode==='off' || !income.bonus_settings ? {
    workStartDate: startDate, customStart: !startDate, payMonth: 2, payDay: 28, yearOffset: 1,
  } : income.bonus_settings);
  const title = editor === 'savings' ? '每月储蓄目标' : editor === 'bonus' ? '年终奖' : original ? '编辑期权授予' : '添加期权授予';
  const [mode, setMode] = useState(income.bonus_settings?.mode ?? 'fixed');
  const [months, setMonths] = useState(String(settings.months || 3));
  const [parts, setParts] = useState((settings.parts?.length ? settings.parts : [settings]).map(
    /* 百分比保留输入中的小数。 */ p => ({ payMonth:p.payMonth, payDay:p.payDay, yearOffset:p.yearOffset,
      percent:String('share' in p ? Number(p.share)/100 : 100) })));
  // changePart 只更新选中的分期。
  function changePart(index:number, patch:Partial<typeof parts[number]>) {
    setParts(parts.map((p,i)=>i===index ? {...p,...patch} : p));
  }
  const schedule = parts.map(/* 提交时以万分比存储。 */ ({percent,...p})=>({...p,share:Math.round(Number(percent)*100)}));
  const total = schedule.reduce(/* 合计比例。 */ (sum,p)=>sum+p.share,0);
  const preview = editor==='bonus' && total===10000 ? nextBonus(Number(bonus),
    {...settings,mode,months:Number(months),parts:schedule}, income.forecast_as_of,income.base_salary,income.rates,income.excludedYears) : null;
  const { version } = income;

  useEffect(/* 使用原生对话框限制焦点，并在关闭时将焦点交还给入口。 */ () => {
    const element = dialog.current!;
    element.showModal();
    return /* 卸载时解除模态状态。 */ () => element.close();
  }, []);

  // save 仅在服务端确认保存后关闭，失败时保留输入以供重试。
  async function save(input: IncomeInput) {
    setError('');
    try {
      await onSave(input);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败，请重试');
    }
  }

  // submit 按编辑内容构造局部请求，单份授予更新时保留其他授予。
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    if (editor === 'savings') {
      const data = new FormData(event.currentTarget);
      void save({ version, monthlySavings: Number(data.get('savings')) });
    } else if (editor === 'bonus') {
      const off = mode==='off' || (mode==='fixed' && Number(bonus)===0);
      if (!off && total!==10000) return setError('分期比例合计必须为 100%');
      const {payMonth,payDay,yearOffset}=schedule[0];
      void save({ version, annualBonus: !off && mode==='fixed' ? Number(bonus) : 0,
        bonusSettings:{ ...settings, mode:off?'off':mode, months:mode==='months'?Number(months):0,
          payMonth,payDay,yearOffset,parts:schedule } });
    } else {
      if (grant.batches.reduce(/* 汇总归属数量。 */ (sum, batch) => sum + batch.quantity, 0) > grant.quantity + 1e-6) {
        setError('归属数量不能超过授予总数量');
        return;
      }
      const options = [...income.options];
      options[editor] = grant;
      void save({ version, options });
    }
  }

  // remove 确认后只移除当前授予及其批次。
  function remove() {
    if (original && window.confirm(`确定删除「${original.name}」及其全部归属批次吗？`)) {
      void save({ version, options: income.options.filter(/* 保留其余授予。 */ (_, i) => i !== editor) });
    }
  }

  return <dialog ref={dialog} className={'income-planner' + (typeof editor === 'number' ? ' grant-dialog' : '')}
    aria-labelledby="income-editor-title" onCancel={/* 保存期间禁止 Escape 关闭。 */ e => {
      e.preventDefault();
      if (!saving) onClose();
    }}>
    <form onSubmit={submit}>
      <h3 id="income-editor-title">{title}</h3>
      <div className="income-fields" inert={saving}>
        {editor === 'savings' ? <div className="planner-grid">
          <label>每月计划储蓄（元）<input type="number" inputMode="decimal" min="0" step="0.01" name="savings"
            defaultValue={income.monthly_savings / 100 || ''} placeholder="选填，默认 0" /></label>
        </div> : editor === 'bonus' ? <>
          <div className="planner-grid">
            <label>计算方式<select value={mode} onChange={e=>setMode(e.target.value as typeof mode)}>
              <option value="fixed">固定金额</option><option value="months">月薪倍数</option><option value="off">停发</option>
            </select></label>
            {mode==='months' && <label>所属年 12 月月薪（倍）<input required type="number" value={months} min="0.01" max="120" step="0.01" onChange={e=>setMonths(e.target.value)} /></label>}
            {mode==='fixed' && <label>全年税前年终奖（元）<input required type="number" inputMode="decimal" min="0" step="0.01"
              value={bonus} placeholder="0.00" onChange={/* 暂时允许清空金额。 */ e => setBonus(e.target.value)} /></label>}
            {mode!=='off' && <>
            <label>入职当年<select value={settings.fullYear?'full':'ratio'} onChange={e=>setSettings({...settings,fullYear:e.target.value==='full'})}>
              <option value="ratio">按在职天数折算</option><option value="full">发放全额</option>
            </select></label>
            <label>奖金起算方式<select value={settings.customStart || !startDate ? "custom" : "hire"}
              onChange={/* 默认跟随基本薪资，特殊情况允许独立起算。 */ e => setSettings({ ...settings, customStart: e.target.value === 'custom', workStartDate: startDate })}>
              {startDate && <option value="hire">跟随入职日 · {startDate}</option>}
              <option value="custom">自定义起算日</option>
            </select></label>
            {(settings.customStart || !startDate) && <label>奖金起算日<input required={mode==="months" || Number(bonus)>0} type="date" value={settings.workStartDate}
              onChange={/* 独立日期仅影响年终奖。 */ e => setSettings({ ...settings, customStart:true, workStartDate:e.target.value })} /></label>}
            </>}
          </div>
          {mode!=='off' && <>
            {parts.map(/* 各期独立选择当年或次年。 */ (p,i)=><fieldset key={i} className="bonus-part">
              <legend>{parts.length===1?'每年一次发放':'第 '+(i+1)+' 期'}</legend>
              <div className="planner-grid">
                <label>发放年度<select value={p.yearOffset} onChange={e=>changePart(i,{yearOffset:Number(e.target.value)})}>
                  <option value={0}>当年</option><option value={1}>次年</option>
                </select></label>
                <label>发放比例（%）<input type="number" min="0.01" max="100" step="0.01" required readOnly={parts.length===1}
                  value={p.percent} onChange={e=>changePart(i,{percent:e.target.value})}/></label>
                <label>月份<select value={p.payMonth} onChange={e=>{
                  const payMonth=Number(e.target.value);
                  changePart(i,{payMonth,payDay:Math.min(p.payDay,bonusMonthDays(payMonth))});
                }}>{Array.from({length:12},(_,n)=><option key={n} value={n+1}>{n+1} 月</option>)}</select></label>
                <label>日期<select value={p.payDay} onChange={e=>changePart(i,{payDay:Number(e.target.value)})}>
                  {Array.from({length:bonusMonthDays(p.payMonth)},(_,n)=><option key={n} value={n+1}>{n+1} 日</option>)}
                </select></label>
              </div>
              {parts.length>1 && <button type="button" onClick={()=>{
                const rows=parts.filter((_,n)=>n!==i);
                setParts(rows.length===1?[{...rows[0],percent:'100'}]:rows);
              }}>删除本期</button>}
            </fieldset>)}
            <button type="button" disabled={parts.length>=36} onClick={()=>{
              const last=parts[parts.length-1];
              const share=Math.floor(Number(last.percent)*50)/100;
              const payMonth=last.payMonth%12+1;
              setParts([...parts.slice(0,-1),{...last,percent:String(Math.round((Number(last.percent)-share)*100)/100)},
                {payMonth,payDay:Math.min(last.payDay,bonusMonthDays(payMonth)),yearOffset:last.payMonth===12?1:last.yearOffset,percent:String(share)}]);
            }}>＋ 添加分期</button>
            {preview && <p className="bonus-preview">按新规则，{preview.earningYear} 年度奖金将于 {preview.date} 到账 <b>{amountText(preview.amount/100)}</b>（本期预估）</p>}
            <p className="planner-help">每年重复，按发放时间先后填写。比例合计 {total/100}%，预计到手为税前的 90%。2 月 29 日在平年按 28 日发放。起算日前的分期不发放。</p>
            {mode==='months' && !income.base_salary && !income.rates?.length && <p className="planner-help">设置月薪后才能预测奖金金额。</p>}
          </>}
          {!!income.bonuses?.length && <p className="planner-help">保存后将替换未确认的旧年度计划。已有到账或未发放记录的年度保留原安排。</p>}
        </> : <GrantEditor grant={grant} onChange={setGrant} />}
      </div>
      <div className="income-actions">
        {error && <div role="alert" className="planner-error">{error}</div>}
        {original && <button type="button" className="planner-remove" disabled={saving} onClick={remove}>删除授予</button>}
        <button type="button" disabled={saving} onClick={onClose}>取消</button>
        <button type="submit" disabled={saving}>{saving ? '保存中…' : '保存'}</button>
      </div>
    </form>
  </dialog>;
}

// bonusMonthDays 以闰年为基准，允许设置每年 2 月 29 日发放。
function bonusMonthDays(month: number) {
  return new Date(Date.UTC(2000, month, 0)).getUTCDate();
}

// BonusYears 按所属年展示分期与预计到手总额，已确认的年度只读。
function BonusYears({income,receipts={},saving,onSave}:PlannerProps) {
  const rule=income.bonus_settings!;
  const first=Math.max(1900, Number(rule.workStartDate.slice(0,4)));
  const current=Number(income.forecast_as_of.slice(0,4));
  const [offset,move]=useState(0);
  const [error,setError]=useState('');
  const anchor=Math.max(first,current-1);
  const from=Math.max(first,anchor+offset);
  const until=Math.min(anchor+offset+5,2200);
  const disabledYears=income.excludedYears ?? [];
  // toggle 提交单个年度，失败时继续显示服务端原值。
  async function toggle(year:number,enabled:boolean){
    setError('');
    try { await onSave({version:income.version,bonusYear:{year,enabled}}); }
    catch(err){setError(err instanceof Error?err.message:'保存失败，请重试');}
  }
  return <details className="bonus-years">
    <summary>年度发放管理{disabledYears.length>0 && <span> · 停发 {disabledYears.join('、')} 年</span>}</summary>
    <p>按奖金所属年切换，包含次年发放的分期。重新开启后沿用统一规则。</p>
    <div className="income-row">
      <button type="button" disabled={from<=first || saving} onClick={()=>move(offset-6)}>更早</button>
      <strong>{from} – {until} 年</strong>
      <button type="button" disabled={until>=2200 || saving} onClick={()=>move(offset+6)}>更晚</button>
    </div>
    {Array.from({length:until-from+1},(_,index)=>{
      const year=from+index;
      const old=income.bonuses?.find(p=>p.year===year);
      const enabled=!disabledYears.includes(year) && old?.mode!=='none';
      const confirmed=Object.values(receipts).filter(r=>r.slip.kind==='bonus' && r.slip.earning_year===year);
      const parts=bonusPayments(year,income.annual_bonus/100,rule,income.base_salary,income.rates);
      const dates=old?.parts?.length?old.parts:parts;
      const net=parts.reduce((sum,p)=>sum+p.amount,0);
      const state=confirmed.length<dates.length?'部分已确认':confirmed.every(r=>r.unpaid)?'未发放':confirmed.every(r=>!r.unpaid)?'已到账':'已确认';
      return <div className="income-row bonus-year" key={year}>
        <div><strong>{year} 年度</strong>
          <p>{dates.map(p=>p.date).join('、') || '无可发放分期'}</p>
        </div>
        <div className="bonus-year-net">{!enabled?'停发':old?'原安排':net>0?'预计 '+amountText(net/100):'暂无金额'}</div>
        {confirmed.length ? <span title="已有到账或未发放记录，年度已锁定">{state}</span> :
          <button type="button" role="switch" aria-label={year+' 年度年终奖'} aria-checked={enabled}
            disabled={saving} onClick={()=>void toggle(year,!enabled)}><i/>{enabled?'开':'关'}</button>}
      </div>;
    })}
    {error && <p role="alert">{error}</p>}
  </details>;
}

// IncomePlanner 展示奖金与期权设置卡片或储蓄计划工具栏，按需打开一个编辑框。
export function IncomePlanner(props: PlannerProps) {
  const { income } = props;
  const [editor, setEditor] = useState<Editor | null>(null);
  const bonus = income.annual_bonus / 100;
  const rule = income.bonus_settings;
  const enabled = rule?.mode==='months' || (rule?.mode!=='off' && bonus>0);
  const next = income.cashflows.find(/* 从服务端结果读取下一次实际有金额的奖金。 */ e => e.kind === 'bonus');

  return <div className={props.savingsOnly ? "income-summary" : "income-summary income-extras"}>
    {!props.savingsOnly ? <>
    <section className="salary-card">
      <div className="income-row">
        <div>
          <h3>年终奖</h3>
          {enabled && rule ? <>
            <p>{rule.mode==='months' ? '所属年 12 月月薪 × '+rule.months : '全年税前 '+amountText(bonus)} · {rule.fullYear?'不折算':'按在职天数折算'}</p>
            {(rule.parts?.length ? rule.parts : [rule]).map((p,i)=><p key={i}>{p.yearOffset?'次年':'当年'} {p.payMonth} 月 {p.payDay} 日发放 {rule.parts?.[i] ? rule.parts[i].share/100+'%' : '全额'}</p>)}
          </> : <p>{rule?.mode==='off'?'已停发':'未设置'}</p>}
          {!!income.bonuses?.length && <p>保留原安排的年度 · {income.bonuses.map(b=>b.year).join('、')}</p>}
          {next && <p>下次发放 {next.date} · 预计到手 {amountText(next.amount / 100)}</p>}
        </div>
        <button type="button" disabled={props.saving} onClick={/* 编辑奖金规则。 */ () => setEditor('bonus')}>{enabled ? '修改年终奖' : '设置年终奖'}</button>
      </div>
      {enabled && rule && <BonusYears {...props}/>}
    </section>
    <section className="salary-card">
      <div className="income-row">
        <div><h3>期权授予</h3>{!income.options.length && <p>暂无授予</p>}</div>
        <button type="button" disabled={props.saving} onClick={/* 新增授予。 */ () => setEditor(income.options.length)}>添加期权授予</button>
      </div>
      {income.options.map(/* 每份授予只显示摘要。 */ (item, i) => <div className="income-row grant-summary" key={i}>
        <div><b>{item.name}</b><p>{item.quantity} 份 · {item.currency} · {item.batches?.length ?? 0} 期归属</p></div>
        <button type="button" disabled={props.saving} aria-label={'编辑期权 ' + item.name} onClick={/* 编辑指定授予。 */ () => setEditor(i)}>编辑</button>
      </div>)}
    </section>
    </> : <header className="income-row">
      <h2>储蓄计划</h2>
      <button className="income-primary" type="button" disabled={props.saving} onClick={/* 仅更新目标。 */ () => setEditor('savings')}>设置储蓄目标</button>
    </header>}
    {editor !== null && <IncomeEditor {...props} editor={editor} onClose={/* 关闭时销毁草稿。 */ () => setEditor(null)} />}
  </div>;
}
