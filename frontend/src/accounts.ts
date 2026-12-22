import type { Asset } from "./Dashboard";

// Account 保存账户资料，余额始终从资产汇总。
export type Account = {
  id: number;
  kind: string;
  name: string;
  institution: string;
  version: number;
  archive: boolean;
};
// Entry 额外携带归属版本、最近观测及三个独立日期。
export type Entry = Asset & {
  account_id: number;
  link_id: number;
  cny: number | null;
  confirmed: string;
  rate_date: string;
  price_date: string;
  observation: { id: number; amount: number; currency: string; source: string; date: string };
};
// Book 表示后端同一读事务返回的完整视图，total_cny 为扣除负债后的净资产。
export type Book = { assets: Entry[]; accounts: Account[]; assets_cny: number; liabilities_cny: number; total_cny: number; complete: boolean };
// Change 描述预览或已提交的批次。
export type Change = {
  interest?: number;
  receipt?:import("./salary").Receipt;
  impact?: { complete: boolean; delta: number; accounts: Record<string, number> };
  id: number;
  kind: string;
  account?: Account;
  old?: Account;
  date: string;
  undo_of: number;
  before: Entry[] | null;
  after: Entry[] | null;
};
// groupAccounts 将未归属资产单列，保留空账户和缺少汇率的状态。
export function groupAccounts(accounts: Account[], assets: Entry[]) {
  const active = accounts.filter(/* 仅展示生效账户。 */ (a) => !a.archive);
  const targets = [
    ...active,
    { id: 0, name: "待分配", kind: "unassigned", institution: "", version: 0, archive: false },
  ];
  return targets.map(
    /* 只使用后端逐项折算结果。 */ (a) => {
      const items = assets.filter(/* 同一资产只有一项归属。 */ (x) => x.account_id === a.id);
      return {
        ...a,
        items,
        total: items.reduce(/* 汇总带符号人民币金额，负债已由后端返回负值。 */ (s, x) => s + (x.cny ?? 0), 0),
        complete: items.every(/* 缺汇率时不展示为完整余额。 */ (x) => x.cny !== null),
      };
    },
  );
}
// changeItem 构造变更时锁定当前资产、归属及观测版本。
export function changeItem(x: Entry) {
  return { id: x.id, version: x.version, link_id: x.link_id, observation_id: x.observation.id };
}
// minorInput 将十进制输入精确转为原币最小单位，拒绝溢出和多余小数。
export function minorInput(raw: string) {
  const [whole, part = ""] = raw.split(".");
  const value = Number(whole + part.padEnd(2, "0"));
  if (!/^\d+(\.\d{1,2})?$/.test(raw) || !Number.isSafeInteger(value))
    throw new Error("请输入非负金额，最多两位小数");
  return value;
}
