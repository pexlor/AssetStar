import type { Asset } from "./Dashboard";

// assetLabel 按类别生成名称，去掉导入名称里的账户前缀。
function assetLabel(x: Asset, currencyName: string) {
  if (x.category === "deposit") return currencyName + "存款";
  if (x.category === "housing") return x.currency === "CNY" ? "公积金" : currencyName + "公积金";
  const name = x.name.split(/[｜|]/).pop()?.trim() || x.name;
  if (x.category === "fixed" || name !== x.name.trim()) return name;
  return name.replace(/^(?:(?:复星|富途|星财富)(?:证券)?[\s·：:]+|富途(?:证券)?(?=谷歌))/, "") || x.code || name;
}

// groupHoldings 合并同币种余额和同类别同代码证券，跨币种市值先折算，保留原始明细。
export function groupHoldings(assets: Asset[], currencies: Record<Asset["currency"], string>, rates: Partial<Record<Asset["currency"],number>>) {
  const groups = new Map<string, Asset[]>();
  for (const x of assets) {
    const code = x.code?.trim().toUpperCase();
    const balance = x.category === "deposit" || x.category === "housing";
    const key = balance ? x.category + ":" + x.currency
      : code && x.category !== "fixed" ? x.category + ":" + code : String(x.id);
    const parts = groups.get(key);
    if (parts) parts.push(x);
    else groups.set(key, [x]);
  }
  return Array.from(groups.values()).map(/* 仅对展示副本调整金额和名称。 */ parts => {
    const first = parts[0];
    const mixed = parts.some(/* 判断是否需要换算。 */ x => x.currency !== first.currency);
    const currency = mixed ? "CNY" : first.currency;
    const missing = mixed && parts.some(/* 缺少汇率时隐藏不完整的合计。 */ x => !rates[x.currency]);
    let amount = 0, weighted = 0, units = 0;
    for (const x of parts) {
      const value = mixed ? x.amount * (rates[x.currency] ?? 0) : x.amount;
      amount += value;
      weighted += value * x.annual_rate;
      units += x.quantity ?? 0;
    }
    const name = assetLabel(first, first.currency === "HKD" ? "港元" : currencies[first.currency]);
    return {
      ...first, parts, name, amount, currency, missing,
      quantity: parts.every(/* 缺少份额时不显示部分合计。 */ x => x.quantity != null) ? units : null,
      annual_rate: amount ? weighted / amount : first.annual_rate,
      liveQuote: mixed ? undefined : first.liveQuote,
    };
  });
}
