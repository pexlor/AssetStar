import type { Asset } from "./Dashboard";

// ledgerDate 使用与账本一致的北京时间确定自然日。
export function ledgerDate(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
}

// dueItems 按日期列出存款和负债，未填日期的条目排到最后。
export function dueItems(assets: Asset[], today: string) {
  return assets.filter(/* 仅展示可管理期限的记录。 */ a => a.category === "deposit" || a.category === "liability")
    .map(/* 统一用 UTC 日期差，避免夏令时影响。 */ asset => {
      const days = asset.due_date ? (Date.parse(asset.due_date) - Date.parse(today)) / 86400000 : Infinity;
      const action = asset.category === "liability" ? "还款" : "到期";
      const label = days === Infinity ? "未设日期" : days < 0
        ? (asset.category === "liability" ? "还款日已过" : "已到期") + " " + -days + " 天"
        : days === 0 ? "今天" + action : days + " 天后" + action;
      return { asset, days, label };
    }).sort(/* 日期相同则保持原始顺序。 */ (a,b) => a.days - b.days);
}
