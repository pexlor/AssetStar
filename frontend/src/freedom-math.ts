import type { Asset } from "./Dashboard";

type Category = Asset["category"];
export type Plan = {
  monthly: number;
  essential: number;
  rate: number;
  invest: Category[];
  liquid: Category[];
  version: number;
};

export const categories: Category[] = [
  "deposit",
  "money",
  "stock",
  "fund",
  "housing",
  "fixed",
];

// balances 按类别折算人民币分，缺少汇率的分类保持未知。
export function balances(
  assets: Pick<Asset, "category" | "amount" | "currency">[],
  rates: Partial<Record<Asset["currency"], number>>,
) {
  const sums = new Map<Category, number | null>();
  for (const { category, amount, currency } of assets) {
    const rate = rates[currency];
    const sum = sums.get(category);
    sums.set(
      category,
      sum === null || !rate || rate < 0 || !Number.isFinite(rate)
        ? null
        : (sum ?? 0) + amount * rate,
    );
  }
  return sums;
}

// scopeTotal 仅合计选中的类别，最后统一舍入到分。
export function scopeTotal(
  scope: Category[],
  sums: ReturnType<typeof balances>,
) {
  let total = 0;
  for (const key of scope) {
    const amount = sums.get(key);
    if (amount === null) return null;
    total += amount ?? 0;
  }
  return Math.round(total);
}

// parseInput 将元或百分数精确限制到两位小数，拒绝空值、负值和超范围输入。
export function parseInput(raw: string, max: number) {
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return 0;
  const value = Math.round(Number(raw) * 100);
  return value <= max ? value : 0;
}

// progress 目标向上取整到分，生活保障只计算能够覆盖的完整月份。
export function progress(plan: Plan, sums: ReturnType<typeof balances>) {
  const { monthly, essential, rate } = plan;
  const invested = scopeTotal(plan.invest, sums);
  const cash = scopeTotal(plan.liquid, sums);
  const target = monthly && rate ? Math.ceil((monthly * 120000) / rate) : null;
  return {
    target,
    invested,
    cash,
    ratio: target && invested !== null ? (invested / target) * 100 : null,
    gap: target && invested !== null ? target - invested : null,
    months: essential && cash !== null ? Math.floor(cash / essential) : null,
  };
}
