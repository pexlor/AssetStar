// 收入计划编辑界面：维护工资、年终奖、期权授予、归属与变现安排。

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { generateBatches, nextBonus, type IncomeSettings, type IncomeInput, type OptionGrant, type OptionBatch } from './income';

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
  income: IncomeSettings;
  saving: boolean;
  onSave: (input: IncomeInput) => Promise<void>;
};

// Editor 用数组下标定位单份授予，末尾下标代表新增。
type Editor = 'salary' | 'bonus' | number;

// IncomeEditor 仅在打开时创建单项草稿，提交成功或取消后丢弃。
function IncomeEditor({ income, saving, onSave, editor, onClose }: PlannerProps & {
  editor: Editor;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState('');
  const original = typeof editor === 'number' ? income.options[editor] : undefined;
  const [grant, setGrant] = useState<OptionGrant>(original ?? {
    name: '', currency: 'CNY', quantity: 100, strikePrice: 0, marketPrice: 0, taxRate: 0, batches: [],
  });
  const [bonus, setBonus] = useState(income.annual_bonus ? String(income.annual_bonus / 100) : '');
  const [settings, setSettings] = useState(income.bonus_settings ?? {
    workStartDate: '', payMonth: 2, payDay: 28, yearOffset: 1,
  });
  const title = editor === 'salary' ? '工资与储蓄' : editor === 'bonus' ? '年终奖' : original ? '编辑期权授予' : '添加期权授予';
  const preview = Number(bonus) > 0 && settings.workStartDate
    ? nextBonus(Number(bonus), settings, income.forecast_as_of) : null;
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
    if (editor === 'salary') {
      const data = new FormData(event.currentTarget);
      void save({ version, monthlySalary: Number(data.get('salary')), monthlySavings: Number(data.get('savings')) });
    } else if (editor === 'bonus') {
      void save({ version, annualBonus: Number(bonus), bonusSettings: Number(bonus) > 0 ? settings : undefined });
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
        {editor === 'salary' ? <div className="planner-grid">
          <label>月工资（元）<input required type="number" inputMode="decimal" min="0" step="0.01" name="salary"
            defaultValue={income.monthly_salary || income.monthly_savings ? income.monthly_salary / 100 : ''} placeholder="0.00" /></label>
          <label>每月预计储蓄（元）<input type="number" inputMode="decimal" min="0" step="0.01" name="savings"
            defaultValue={income.monthly_savings / 100 || ''} placeholder="选填，默认 0" /></label>
        </div> : editor === 'bonus' ? <>
          <div className="planner-grid">
            <label>全年税前年终奖（元）<input required type="number" inputMode="decimal" min="0" step="0.01"
              value={bonus} placeholder="0.00" onChange={/* 暂时允许清空金额。 */ e => setBonus(e.target.value)} /></label>
            <label>入职日期<input required={Number(bonus) > 0} type="date" value={settings.workStartDate}
              onChange={/* 更新奖金起算日。 */ e => setSettings({ ...settings, workStartDate: e.target.value })} /></label>
            <label>发放月份<select value={settings.payMonth} onChange={/* 切换月份时将日期限定在月末以内。 */ e => {
              const payMonth = Number(e.target.value);
              setSettings({ ...settings, payMonth, payDay: Math.min(settings.payDay, bonusMonthDays(payMonth)) });
            }}>{Array.from({ length: 12 }, /* 列出月份。 */ (_, i) => <option key={i} value={i+1}>{i+1} 月</option>)}</select></label>
            <label>发放日<select value={settings.payDay}
              onChange={/* 更新发放日。 */ e => setSettings({ ...settings, payDay: Number(e.target.value) })}>
              {Array.from({ length: bonusMonthDays(settings.payMonth) }, /* 只列出可用日期。 */ (_, i) => <option key={i} value={i+1}>{i+1} 日</option>)}
            </select></label>
            <label>奖金所属年度<select value={settings.yearOffset}
              onChange={/* 更新所属年度。 */ e => setSettings({ ...settings, yearOffset: Number(e.target.value) })}>
              <option value={1}>上一年度</option><option value={0}>当年度</option>
            </select></label>
          </div>
          {preview && preview.amount > 0 && <p className="bonus-preview">{preview.date} 预计到手 <b>{amountText(preview.amount / 100)}</b>
            （{preview.earningYear} 年在职比例 {(preview.ratio * 100).toFixed(2)}%）</p>}
          <p className="planner-help">按所属年度在职天数折算，预计到手 90%。入职当天计入在职天数，2 月 29 日在平年按 28 日发放。填 0 可停用年终奖。</p>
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

// IncomePlanner 默认展示已保存金额和近期到账，按需打开一个编辑框。
export function IncomePlanner(props: PlannerProps) {
  const { income } = props;
  const [editor, setEditor] = useState<Editor | null>(null);
  const salary = income.monthly_salary / 100;
  const savings = income.monthly_savings / 100;
  const bonus = income.annual_bonus / 100;
  const upcoming = income.cashflows.slice(0, 8);
  const next = income.cashflows.find(/* 从服务端结果读取下一次实际有金额的奖金。 */ e => e.kind === 'bonus');

  return <div className="income-summary">
    <div className="income-row">
      <h2>工资与储蓄</h2>
      <button type="button" className="income-primary" onClick={/* 编辑月度金额。 */ () => setEditor('salary')}>
        {salary || savings ? '修改工资与储蓄' : '记录工资'}
      </button>
    </div>
    <dl className="income-metrics">
      <div><dt>月工资</dt><dd>{amountText(salary)}</dd></div>
      <div><dt>每月预计储蓄</dt><dd>{amountText(savings)}</dd></div>
      <div><dt>全年工资</dt><dd>{amountText(salary * 12)}</dd></div>
    </dl>
    <section>
      <div className="income-row">
        <h3>年终奖</h3>
        <button type="button" onClick={/* 编辑奖金规则。 */ () => setEditor('bonus')}>{bonus ? '修改年终奖' : '设置年终奖'}</button>
      </div>
      {bonus > 0 ? <>
        <p>全年税前 {amountText(bonus)} · 预计到手 {amountText(bonus * .9)}</p>
        {next && <p>下次发放 {next.date} · 预计到手 {amountText(next.amount / 100)}</p>}
      </> : <p>未设置</p>}
    </section>
    <section>
      <div className="income-row">
        <div><h3>期权授予</h3>{!income.options.length && <p>暂无授予</p>}</div>
        <button type="button" onClick={/* 新增授予。 */ () => setEditor(income.options.length)}>添加期权授予</button>
      </div>
      {income.options.map(/* 每份授予只显示摘要。 */ (item, i) => <div className="income-row grant-summary" key={i}>
        <div><b>{item.name}</b><p>{item.quantity} 份 · {item.currency} · {item.batches.length} 期归属</p></div>
        <button type="button" aria-label={'编辑期权 ' + item.name} onClick={/* 编辑指定授予。 */ () => setEditor(i)}>编辑</button>
      </div>)}
    </section>
    {upcoming.length > 0 && <section className="upcoming-income">
      <details>
        <summary>近期到账 · {upcoming[0].date} {upcoming[0].name} {amountText(upcoming[0].amount / 100, upcoming[0].currency)}</summary>
        <ul>{upcoming.map(/* 按日期展示接下来最多八次到账。 */ (e, i) => <li key={i}>
          <span>{e.date} · {e.name}{e.earning_year ? `（${e.earning_year} 年度）` : ''}</span>
          <b>{amountText(e.amount / 100, e.currency)}</b>
        </li>)}</ul>
      </details>
    </section>}
    <p>收入计划不会自动计入资产。实际到账后，请在资产页更新余额。</p>
    {editor !== null && <IncomeEditor {...props} editor={editor} onClose={/* 关闭时销毁草稿。 */ () => setEditor(null)} />}
  </div>;
}
