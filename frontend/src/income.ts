// 收入计划数据模型与计算工具：生成期权归属批次并预览下次年终奖。

// BonusSettings 描述入职日期、奖金领取月日和奖金所属年度偏移。
export type BonusDate = { payMonth:number; payDay:number; yearOffset:number; share:number };
// 旧记录无 mode，按固定金额和原领取日期读取。
export type BonusSettings = { mode?: 'fixed'|'months'|'off'; months?:number; fullYear?:boolean; parts?:BonusDate[]; customStart?: boolean; workStartDate: string; payMonth: number; payDay: number; yearOffset: number };
// OptionBatch 描述一批期权的归属日期、数量和变现方式。
export type OptionBatch = { id?: string; vestDate: string; quantity: number; cashMode: 'immediate' | 'date' | 'hold'; cashDate: string };
// OptionGrant 描述一份期权授予的币种、价格、税率与归属批次。
export type OptionGrant = { name: string; currency: string; quantity: number; strikePrice: number; marketPrice: number; taxRate: number; batches: OptionBatch[] };
// Cashflow 表示指定日期到账的收入，金额以最小货币单位记录。
export type Cashflow = { gross?: number; key?: string; date: string; amount: number; currency: string; kind?: string; name?: string; work_ratio?: number; earning_year?: number };
// IncomeSettings 对应后端收入响应，金额使用最小货币单位并包含预测现金流。
export type IncomeSettings = { excludedYears?:number[]; base_salary:number; rates?:PayRate[]; bonuses?:YearBonus[]; version: number; monthly_salary: number; monthly_savings: number; annual_bonus: number; updated_at: string | null; bonus_settings: BonusSettings | null; options: OptionGrant[]; cashflows: Cashflow[]; forecast_as_of: string };
// IncomeInput 按版本局部更新，金额以元提交，未编辑的部分由服务端保留。
export type IncomeInput = { version: number } & (
  | { bonusYear:{year:number;enabled:boolean} }
  | { monthlySavings: number }
  | { rates:PayRate[]; baseSalary:number }
  | { annualBonus: number; bonusSettings?: BonusSettings }
  | { options: OptionGrant[] }
);

// Generate regular installments after an optional first cliff. Clamp month ends
// instead of JavaScript's default date rollover (Jan 31 -> March).
// generateBatches 按首期比例生成后续归属批次，将月末日期限制在目标月份内并保留授予总数量。
export function generateBatches(quantity: number, firstDate: string, periods: number, intervalMonths: number, firstPercent: number): OptionBatch[] {
  if (!firstDate || quantity <= 0 || periods < 1 || periods > 1200 || firstPercent < 0 || firstPercent > 100) return [];
  const start = new Date(`${firstDate}T00:00:00Z`);
  if (!Number.isFinite(start.getTime())) return [];
  const first = periods === 1 ? quantity : quantity * firstPercent / 100;
  if (periods > 1 && (first <= 0 || first >= quantity)) return [];
  let assigned = 0;
  return Array.from({ length: periods }, /* 计算当前批次的月末截断日期和数量，最后一批补齐舍入余量。 */ (_, index) => {
    const month = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + index * intervalMonths, 1));
    const lastDay = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).getUTCDate();
    month.setUTCDate(Math.min(start.getUTCDate(), lastDay));
    const part = index === periods - 1 ? quantity - assigned : Number((index === 0 ? first : (quantity - first) / (periods - 1)).toFixed(6));
    assigned += part;
    return { vestDate: month.toISOString().slice(0, 10), quantity: Number(part.toFixed(6)), cashMode: 'immediate', cashDate: '' };
  });
}

// bonusPayments 计算一个所属年的预计分期，日期可能跨至次年。
export function bonusPayments(year:number, bonus:number, settings:BonusSettings, base=0, rates:PayRate[]=[]) {
    const start=Date.parse(settings.workStartDate+'T00:00:00Z');
    if (!Number.isFinite(start) || settings.mode==='off' || year<new Date(start).getUTCFullYear()) return [];
    const parts = settings.parts?.length ? settings.parts : [{...settings,share:10000}];
    const payments=[];
    const a=Date.UTC(year,0,1), z=Date.UTC(year+1,0,1);
    const ratio=settings.fullYear ? 1 : (z-Math.max(a,start))/(z-a);
    const salary=rates.filter(r=>r.month<=year+'-12').at(-1)?.salary ?? base;
    const gross=settings.mode==='months' ? Math.round(salary*(settings.months ?? 0)) : Math.round(bonus*100);
    const net=Math.round((settings.mode ? Math.round(gross*ratio) : gross*ratio)*.9);
    let share=0, prior=0;
    for (const p of parts) {
      share+=p.share;
      const cumulative=Math.round(net*share/10000);
      const amount=cumulative-prior;
      prior=cumulative;
      const y=year+p.yearOffset;
      const last=new Date(Date.UTC(y,p.payMonth,0)).getUTCDate();
      const date=new Date(Date.UTC(y,p.payMonth-1,Math.min(last,p.payDay))).toISOString().slice(0,10);
      if (!settings.mode || date>=settings.workStartDate) payments.push({date,ratio,amount,earningYear:year});
    }
    return payments;
}

// nextBonus 跳过已停发年度，从相邻所属年查找最近一次实际发放。
export function nextBonus(bonus:number, settings:BonusSettings, today:string, base=0, rates:PayRate[]=[], excluded:number[]=[]) {
  const first=Math.max(Number(today.slice(0,4))-1, Number(settings.workStartDate.slice(0,4)));
  const skipped=new Set(excluded);
  let next: ReturnType<typeof bonusPayments>[number] | null=null;
  for(let year=first;year<=first+2+skipped.size;year++){
    if(skipped.has(year)) continue;
    for(const p of bonusPayments(year,bonus,settings,base,rates)){
      if(p.amount>0 && p.date>today && (!next || p.date<next.date)) next=p;
    }
  }
  return next;
}

// PayRate 按自然月调整税前月薪，单位为分。
export type PayRate={month:string; salary:number};
// YearBonus 按所属年设置的例外规则，分期占比以万分之一为单位。
export type YearBonus={year:number;mode:"fixed"|"months"|"none";amount:number;months:number;parts:{date:string;share:number}[]};

// bonusLabel 按全年计划的发放日期确定期次，已到账的分期仍计入总期数。
export function bonusLabel(event: Cashflow, plans: YearBonus[] = []) {
  if (event.name?.includes(" · 第")) return event.name;
  const title = event.earning_year ? `${event.earning_year} 年终奖` : "年终奖";
  const parts = plans?.find(/* 匹配奖金所属年度。 */ plan => plan.year === event.earning_year)?.parts;
  if (!parts || parts.length < 2) return title;
  const index = parts.findIndex(/* 同一年度的分期日期唯一。 */ part => part.date === event.date);
  return index < 0 ? title : `${title} · 第 ${index + 1}/${parts.length} 期`;
}
