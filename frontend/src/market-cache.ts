// CachedMarketRate 描述缓存年化的区间、有效性和同步状态。
export type CachedMarketRate = {
 category?: string;
 code?: string;
 annualRate: number;
 annualReady?: boolean;
 requestedDays: number;
 pending?: boolean;
 stale?: boolean;
};
// marketCacheKey 生成界面行情映射键，统一代码大小写。
export const marketCacheKey=(category:string,code:string)=>`${category}:${code.trim().toUpperCase()}`;

// marketErrorText 汇总批量请求和各证券自带的异常，保留证券代码与错误原文。
export function marketErrorText(items: Array<{code?: string; error?: string}>) {
  const messages = new Set<string>();
  for (const {code, error} of items) {
    if (error) messages.add(code ? `${code} · ${error}` : error);
  }
  return [...messages].join("\n");
}

// mergeMarketResults 仅合并当前区间的有效年化，保留补齐中的旧成功结果。
export function mergeMarketResults<T extends CachedMarketRate>(previous:Record<string,T>,results:T[],days:number):Record<string,T>{
 const next:Record<string,T>={};
 for(const [key,value] of Object.entries(previous)){
  if(value.requestedDays===days && value.annualReady===true && Number.isFinite(value.annualRate))next[key]=value;
 }
 for(const result of results){
  if(result.category && result.code && result.requestedDays===days && result.annualReady===true && Number.isFinite(result.annualRate))next[marketCacheKey(result.category,result.code)]=result;
 }
 return next;
}
// needsMarketRate 判断持仓是否依赖支持的数据源提供历史年化。
export function needsMarketRate(asset:{category:string;code:string|null}){
 return Boolean(asset.code && (asset.category==='stock'||asset.category==='fund'||(asset.category==='money'&&/^\d{6}$/.test(asset.code))));
}
// missingMarketRates 找出当前区间尚无有效年化的持仓，避免按零利率推演。
export function missingMarketRates(assets:Array<{category:string;code:string|null}>,rates:Record<string,CachedMarketRate>,days:number){
 return assets.filter(asset=>{
  if(!needsMarketRate(asset))return false;
  const value=rates[marketCacheKey(asset.category,asset.code!)];
  return !value||value.annualReady!==true||value.requestedDays!==days||!Number.isFinite(value.annualRate);
 });
}

// shouldApplyMarketResponse 拒绝已切换区间或被较新请求取代的迟到响应。
export function shouldApplyMarketResponse(responseDays:number,activeDays:number,responseGeneration:number,currentGeneration:number){
 return responseDays===activeDays && responseGeneration===currentGeneration;
}

// PriceReference 保存与报价同币种的历史价格及日期。
export type PriceReference = { date: string; price: number; currency: string };

// 选择报价日前最近的同币种有效基准，供列表、排序和涨跌幅共用。
export function priceReference(date: string, currency: string, references: PriceReference[] = []) {
  if (!date || !currency) return;
  return references.find(/* 后端按日期降序提供基准。 */ item =>
    item.date && item.date < date && item.currency === currency && Number.isFinite(item.price) && item.price > 0);
}

// 格式化相对上一有效报价的变化百分比。
export function priceChange(price: number, date: string, currency: string, references: PriceReference[] = []) {
  if (!date || !Number.isFinite(price) || price <= 0) return;
  const base = priceReference(date, currency, references);
  if (!base) return;
  return formatChange(price, base);
}

// 已确定比较日时直接格式化，沿用两位小数与平盘规则。
export function formatChange(price: number, base: Pick<PriceReference, "date" | "price">) {
  const percent = Number(((price / base.price - 1) * 100).toFixed(2));
  if (!Number.isFinite(percent)) return;
  return { date: base.date, text: (percent > 0 ? "+" : "") + percent.toFixed(2) + "%", direction: percent > 0 ? "up" : percent < 0 ? "down" : "flat" };
}
