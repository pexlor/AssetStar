// 资产仪表盘：通过独立导航视图展示总览、持仓、月收入、行情和历史。

"use client";

import { Terms, TermFields, RepayForm } from "./TermPanel";
import { Accounts, AccountPicker } from "./AccountPanel";
import { DataExport } from "./DataExport";
import Freedom from "./Freedom";
import SalaryCalendarPage from "./SalaryCalendarPage";

import { FormEvent, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pollQuotes, valueHolding, type LiveQuote } from "./live-quotes";
import { historyPath, nearestHistoryIndex, recentWeek } from "./history-chart";
import { groupHoldings } from "./holdings";
import { calculatePortfolio } from "./portfolio";
import { MarketCenter } from "./MarketCenter";
import { MarketError } from "./MarketError";
import { exchangePairs } from "./exchange-rates";
import { mutationHeaders } from "./mutations";
import { marketErrorText, mergeMarketResults, missingMarketRates, needsMarketRate, shouldApplyMarketResponse } from "./market-cache";

// Category 列出仪表盘支持的资产与负债类别。
type Category = "stock" | "fund" | "money" | "deposit" | "housing" | "fixed" | "liability";
// Currency 列出前端支持的资产与收入币种。
type Currency = "CNY" | "USD" | "HKD" | "EUR" | "JPY" | "GBP" | "SGD" | "AUD" | "CAD" | "CHF";
// MarketReturnMeta 描述行情价格、收益率、历史覆盖区间和缓存状态。
type MarketReturnMeta = {
  annualRate: number;
  annualReady?: boolean;
  pending?: boolean;
  fetchedAt?: string;
  error?: string;
  category?: string;
  code?: string;
  requestedDays: number;
  actualDays: number;
  historyLimited: boolean;
  startDate: string;
  endDate: string;
  calculationDate: string;
  stale?: boolean;
  currentPrice?: number;
  priceCurrency?: Currency;
  priceDate?: string;
};
// Asset 表示前端持仓数据及关联行情，金额以最小货币单位记录。
export type Asset = {
  due_date?: string;
  debt_rate?: number;
  archived_at?: string | null;
  id: number;
  version: number;
  name: string;
  category: Category;
  code: string | null;
  amount: number;
  quantity: number | null;
  currency: Currency;
  annual_rate: number;
  note: string;
  created_at: string;
  market_return?: MarketReturnMeta;
  liveQuote?: LiveQuote;
};
// User 表示前端登录用户的基本资料。
type User = { id: number; email: string; displayName: string };
// HistoryEntry 表示某一天的人民币资产快照及其记录时间。
type HistoryEntry = {
  id: number;
  snapshot_date: string;
  total_cny: number;
  trigger: "asset_change" | "exchange_refresh" | "daily_scheduled" | "dashboard_open" | "startup_recovery";
  rate_date: string | null;
};



const categoryMeta: Record<Category, /* 定义资产类别的中文名称、缩写和展示颜色。 */ { name: string; short: string; color: string }> = {
  stock: { name: "股票", short: "股", color: "#ee6a4d" },
  fund: { name: "基金", short: "基", color: "#a78bfa" },
  money: { name: "货币基金", short: "货", color: "#28a88a" },
  deposit: { name: "存款", short: "存", color: "#e7b344" },
  housing: { name: "公积金", short: "积", color: "#5196e3" },
  fixed: { name: "固定资产", short: "固", color: "#8c98a4" },
  liability: { name: "负债", short: "负", color: "#d45746" },
};

const assetColors = ["#34775c", "#e4a83f", "#df7259", "#6f8fd6", "#9a76c4", "#3aa6a0", "#c985a2", "#84975a", "#c47b3d", "#70818d"];
const ASSET_PAGE_SIZE = 5;

// AllocationSegment 描述资产分布图中的名称、金额与显示颜色。
type AllocationSegment = { key: string; label: string; amount: number; color: string };

const currencyMeta: Record<Currency, string> = {
  CNY: "人民币",
  USD: "美元",
  HKD: "港币",
  EUR: "欧元",
  JPY: "日元",
  GBP: "英镑",
  SGD: "新加坡元",
  AUD: "澳元",
  CAD: "加拿大元",
  CHF: "瑞士法郎",
};

const numberFormatters = new Map<string, Intl.NumberFormat>();

// getNumberFormatter 缓存并返回指定格式的中文数字格式化器。
function getNumberFormatter(key: string, options: Intl.NumberFormatOptions) {
  let formatter = numberFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat("zh-CN", options);
    numberFormatters.set(key, formatter);
  }
  return formatter;
}

// money 将以分为单位的金额格式化为人民币。
const money = (cents: number, digits = 0) => getNumberFormatter(`money:${digits}`, {
  style: "currency", currency: "CNY", minimumFractionDigits: digits, maximumFractionDigits: digits,
}).format(cents / 100);

// originalMoney 按资产原始币种格式化金额。
const originalMoney = (cents: number, currency: Currency) => getNumberFormatter(`original:${currency}`, {
  style: "currency", currency, currencyDisplay: "symbol",
  minimumFractionDigits: currency === "JPY" ? 0 : 2,
  maximumFractionDigits: currency === "JPY" ? 0 : 2,
}).format(cents / 100);

// toCny 使用当前汇率将资产市值换算为人民币分。
const toCny = (asset: Asset, rates: Partial<Record<Currency, number>>) =>
  asset.amount * (rates[asset.currency] ?? 0);

// isQuantityAsset 判断资产是否需要记录持有数量。
const isQuantityAsset = (asset: Pick<Asset, "category">) => asset.category === "stock" || asset.category === "fund";

// quantityText 格式化股票或基金的持有数量。
const quantityText = (value: number) => getNumberFormatter("quantity", { maximumFractionDigits: 8 }).format(value);

// priceText 按指定币种格式化单位价格。
const priceText = (value: number, currency: Currency) => getNumberFormatter(`price:${currency}`, {
  style: "currency", currency, maximumFractionDigits: 4,
}).format(value);

// marketKey 生成市场行情缓存的唯一键。
const marketKey = (category: string, code: string) => `${category}:${code.trim().toUpperCase()}`;

// StarMapMark 渲染 Asset Star 的品牌星座图标。
function StarMapMark() {
  return <span className="brand-mark" aria-hidden="true"><svg viewBox="0 0 32 32" fill="none">
    <path d="M8 21 15.5 10l8.5 8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    <path d="m8 21 11.5 3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    <circle cx="8" cy="21" r="2.5" fill="currentColor" /><circle cx="15.5" cy="10" r="2.5" fill="currentColor" /><circle cx="24" cy="18" r="2.5" fill="currentColor" /><circle cx="19.5" cy="24" r="2.2" fill="currentColor" />
  </svg></span>;
}

// navigationPages 定义各独立页面的地址、导航名称与页面标题。
const navigationPages = [
  { hash: "#overview", label: "总览", title: "看看财富生长到哪里了" },
  { hash: "#assets", label: "资产", title: "管理你的每一笔资产" },
  { hash: "#income", label: "收入", title: "管理你的收入" },
  { hash: "#market", label: "行情中心", title: "查看持仓行情" },
  { hash: "#history", label: "历史", title: "回顾资产走过的轨迹" },
  { hash: "#freedom", label: "财务自由", title: "查看财务自由进度" },
] as const;

// readNavigationPage 将有效页面地址映射为独立视图，首页及未知地址返回总览。
function readNavigationPage() {
  if (window.location.hash === "#savings" || window.location.hash === "#payslips" || window.location.hash === "#salary" || window.location.hash === "#income-settings") {
    return { hash: window.location.hash, label: "收入", title: "管理你的收入" };
  }
  return navigationPages.find(/* 按当前地址匹配导航页面。 */ page => page.hash === window.location.hash) ?? navigationPages[0];
}

// Dashboard 承载登录态、账本和行情界面，总览将双向汇率与资产配置分区展示。
export default function Dashboard() {
  const [activePage, setActivePage] = useState(readNavigationPage);
  const activeNav = activePage.hash;
  const inIncome = activeNav === "#savings" || activeNav === "#payslips" || activeNav === "#salary" || activeNav === "#income" || activeNav === "#income-settings";
  useEffect(/* 同步独立页面地址，支持直接打开、刷新及浏览器前进和后退。 */ () => {
    // syncNavigation 按当前地址切换唯一可见页面。
    function syncNavigation() {
      setActivePage(readNavigationPage());
    }
    window.addEventListener("hashchange", syncNavigation);
    return /* 卸载时移除页面导航监听。 */ () => window.removeEventListener("hashchange", syncNavigation);
  }, []);
  useEffect(/* 切换页面后回到顶部，避免沿用上一页面的滚动位置。 */ () => {
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [activeNav]);
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [assetsLoading, setAssetsLoading] = useState(false);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [marketRates, setMarketRates] = useState<Record<string, MarketReturnMeta>>({});
  const [marketPending, setMarketPending] = useState(false);
  const [marketChecked, setMarketChecked] = useState(false);
  const [marketError, setMarketError] = useState("");
  const [exchangeError, setExchangeError] = useState("");
  const [priceError, setPriceError] = useState("");
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [activeFilter, setActiveFilter] = useState<"all" | Category>("all");
  const [assetPage, setAssetPage] = useState(0);
  const [allocationMode, setAllocationMode] = useState<"category" | "asset">("category");
  const activeUserId=useRef<number|null>(null);
  activeUserId.current=user?.id??null;
  const [lookback, setLookback] = useState(3);
  const activeMarketDays = useRef(1095);
  const marketRequestGeneration = useRef(0);
  activeMarketDays.current = lookback * 365;
  const [accountMode,setAccountMode]=useState(false);
  const [initialAccount,setInitialAccount]=useState(0);
  useEffect(/* 每个登录用户独立记住资产浏览方式。 */()=>{
    setAccountMode(user!=null&&localStorage.getItem("assets-mode-"+user.id)==="accounts");
    setInitialAccount(0);
  },[user?.id]);
  const [modalOpen, setModalOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [toast, setToast] = useState("");
  const [selected, setSelected] = useState<Asset | null>(null);
  const [exchangeRates, setExchangeRates] = useState<Partial<Record<Currency, number>>>({ CNY: 1 });
  const [exchangeDate, setExchangeDate] = useState("");
  const [exchangeLoading, setExchangeLoading] = useState(false);
  const [exchangeStale, setExchangeStale] = useState(false);
  const exchangeOutdated = exchangeStale || Boolean(exchangeDate && exchangeDate !== new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" }));

  // loadMarketRates 缓存行情与年化收益率，同时更新当前区间的错误提示。
  const loadMarketRates = useCallback(async (selectedLookback: number, notify = false, signal?: AbortSignal) => {
    const requestGeneration = ++marketRequestGeneration.current;
    setSyncing(true);
    try {
      const response = await fetch(`/api/market?days=${selectedLookback * 365}${notify ? "&refresh=1" : ""}`, { signal });
      const data = await response.json() as /* 定义批量行情查询响应中的结果列表和逐项错误。 */ { results?: MarketReturnMeta[]; errors?: Array<{code: string; error: string}>; error?: string };
      if (response.status === 401) {
        setUser(null);
        return;
      }
      if (!response.ok) throw new Error(data.error || "读取市场收益失败");
      if (!shouldApplyMarketResponse(selectedLookback * 365, activeMarketDays.current, requestGeneration, marketRequestGeneration.current)) return;
      setMarketRates(current => mergeMarketResults(current, data.results ?? [], selectedLookback * 365));
      setMarketPending((data.results ?? []).some(result => result.pending));
      setMarketChecked(true);
      const failures = marketErrorText([...(data.errors ?? []), ...(data.results ?? [])]);
      setMarketError(failures);
      if (notify && !failures) {
        setToast(data.results?.some(result => result.pending) ? "已开始更新行情，完成后自动显示" : `已读取 ${data.results?.length ?? 0} 项最新价格与收益率`);
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      if (!signal?.aborted && shouldApplyMarketResponse(selectedLookback * 365, activeMarketDays.current, requestGeneration, marketRequestGeneration.current)) {
        setMarketError(error instanceof Error ? error.message : "读取市场收益失败");
      }
    } finally {
      if (!signal?.aborted && requestGeneration === marketRequestGeneration.current) setSyncing(false);
    }
  }, []);

  useEffect(/* 首次挂载及登录身份变化时读取仪表盘，清理旧请求以避免迟到响应覆盖。 */ () => {
    const controller = new AbortController();
    fetch("/api/dashboard", { signal: controller.signal })
      .then(/* 校验仪表盘接口状态并解析返回数据，未登录时返回空结果。 */ async (response) => {
        if (response.status === 401) {
          if (!controller.signal.aborted) setUser(null);
          return null;
        }
        const data = await response.json() as /* 定义仪表盘接口返回的用户、持仓、历史、收入和汇率数据。 */ {
          user?: User; assets?: Asset[]; history?: HistoryEntry[];
          rates?: Partial<Record<Currency, number>>; date?: string; stale?: boolean; error?: string; marketResults?: MarketReturnMeta[];
        };
        if (!response.ok) throw new Error(data.error || "读取本地账本失败");
        return data;
      })
      .then(/* 把仪表盘响应写入界面状态。 */ (dashboard) => {
        if (!dashboard || controller.signal.aborted) return;
        setUser(dashboard.user ?? null);
        setAssets(dashboard.assets ?? []);
        setMarketRates(mergeMarketResults({}, dashboard.marketResults ?? [], 1095));
        setHistory(dashboard.history ?? []);
        setExchangeRates(dashboard.rates ?? { CNY: 1 });
        setExchangeDate(dashboard.date ?? "");
        setExchangeStale(Boolean(dashboard.stale));

      })
      .catch(/* 仅处理仍有效的读取失败，取消的旧请求不改变登录态。 */ () => { if (!controller.signal.aborted) setUser(null); })
      .finally(/* 读取失败时清除登录态，让界面回到登录入口。 */ () => {
        if (controller.signal.aborted) return;
        setAssetsLoading(false);
        setAuthLoading(false);
      });
    return /* 登录状态变化或卸载时取消旧的仪表盘请求。 */ () => controller.abort();
  }, [user?.id]);

  useEffect(/* 登录后按回溯年限延迟读取行情，并在依赖变化时清理请求。 */ () => {
    if (!user) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof window.setTimeout>;
    // poll 定期读取当前区间缓存，后台补齐时缩短检查间隔。
    const poll = async () => {
      await loadMarketRates(lookback, false, controller.signal);
      if (!controller.signal.aborted) timer = window.setTimeout(poll, marketPending ? 3000 : 60000);
    };
    timer = window.setTimeout(poll, 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [loadMarketRates, lookback, user, marketPending]);

  useEffect(/* 为临时提示设置自动清除定时器，并在卸载时清理。 */ () => {
    if (!toast) return;
    const timer = window.setTimeout(/* 提示展示到期后清空提示文本。 */ () => setToast(""), 2800);
    return /* 组件清理时取消提示定时器。 */ () => window.clearTimeout(timer);
  }, [toast]);

  const [quotes, setQuotes] = useState<Record<string, LiveQuote>>({});
  const [missingQuotes, setMissingQuotes] = useState<number | null>(null);
  const symbols = useMemo(/* 只为有数量的股票和基金请求行情。 */ () => {
    const keys = new Set<string>();
    for (const asset of assets) {
      if (isQuantityAsset(asset) && asset.code && asset.quantity) keys.add(marketKey(asset.category, asset.code));
    }
    return [...keys];
  }, [assets]);

  useEffect(/* 在总览、持仓和财务自由页独立刷新单价，不等待历史收益率。 */ () => {
    if (!user || !symbols.length || (activeNav !== "#overview" && activeNav !== "#assets" && activeNav !== "#freedom")) return;
    return pollQuotes(
      /* 单项失败时沿用该证券上次有效价格。 */ latest => {
        setQuotes(/* 合并成功报价。 */ previous => ({ ...previous, ...latest }));
        const missing = symbols.filter(/* 统计本轮缺失的证券。 */ key => !latest[key]).length;
        setMissingQuotes(missing);
      },
      /* 会话失效后回到登录页。 */ () => setUser(null),
    );
  }, [user?.id, symbols, activeNav]);

  useEffect(/* 切换用户时清空前一账本的行情。 */ () => {
    setQuotes({});
    setMissingQuotes(null);
    setMarketError("");
    setExchangeError("");
  }, [user?.id]);

  useEffect(/* 切换录入窗口或资产时不沿用上一次查价错误。 */ () => {
    setPriceError("");
  }, [modalOpen, selected?.id, user?.id]);

  const overviewError = [
    marketError, exchangeError,
    symbols.length && missingQuotes && `${missingQuotes} 项报价未更新，沿用原估值`,
  ].filter(Boolean).join("\n");

  const displayAssets = useMemo(/* 单价与历史年化独立更新。 */ () => assets.map(/* 按原始持有数量重新估值。 */ (asset) => {
    if (!asset.code) return asset;
    const key = marketKey(asset.category, asset.code);
    const valued = valueHolding(asset, quotes[key]);
    const marketReturn = marketRates[key];
    if (!marketReturn || marketReturn.requestedDays !== lookback * 365 || marketReturn.annualReady !== true) return valued;
    return { ...valued, annual_rate: marketReturn.annualRate, market_return: marketReturn };
  }), [assets, marketRates, lookback, quotes]);
  // A quote refresh is an enhancement, not a prerequisite for showing the
  // portfolio: each asset already stores its last known market value. Only a
  // genuinely missing currency conversion should block the aggregate view.
  const missingExchangeRate = displayAssets.some(/* 检查相关资产是否缺少有效汇率。 */ (asset) => !exchangeRates[asset.currency]);
  const currentPortfolio = useMemo(/* 仅汇总当前资产并计算非负债资产加权年化。 */ () => calculatePortfolio(displayAssets, exchangeRates, 0), [displayAssets, exchangeRates]);
  const totals = useMemo(/* 按非负债资产与负债分别汇总人民币金额并计算净资产。 */ () => {
    let assetsTotal = 0, liabilitiesTotal = 0;
    for (const asset of displayAssets) {
      const value = toCny(asset, exchangeRates);
      if (asset.category === "liability") liabilitiesTotal += value;
      else assetsTotal += value;
    }
    return { assetsTotal, liabilitiesTotal, netWorth: assetsTotal - liabilitiesTotal };
  }, [displayAssets, exchangeRates]);
  const assetsTotal = totals.assetsTotal;
  const liabilitiesTotal = totals.liabilitiesTotal;
  const total = totals.netWorth;
  const weightedRate=currentPortfolio?.weightedRate??0;
  const assetCount = displayAssets.filter(/* 统计非负债资产数量。 */ (asset) => asset.category !== "liability").length;
  const liabilityCount = displayAssets.length - assetCount;
  const grouped = useMemo(/* 缓存各资产类别的人民币金额合计。 */ () => {
    return (Object.keys(categoryMeta) as Category[]).map(/* 计算当前类别下的资产人民币金额合计。 */ (category) => ({
      category,
      amount: displayAssets.filter(/* 筛选属于当前选定类别的资产。 */ (item) => item.category === category).reduce(/* 累计筛选后资产的人民币市值。 */ (sum, item) => sum + toCny(item, exchangeRates), 0),
    })).filter(/* 仅保留金额为正的资产分布项。 */ (item) => item.amount > 0);
  }, [displayAssets, exchangeRates]);
  const assetAllocations = useMemo(/* 缓存按市值排序的资产分布及展示颜色。 */ () => displayAssets.map(/* 生成单项资产的人民币金额和分布图颜色。 */ (asset, index) => ({
    asset,
    amount: toCny(asset, exchangeRates),
    color: assetColors[index % assetColors.length],
  })).filter(/* 配置图只保留金额为正的非负债资产。 */ (item) => item.asset.category !== "liability" && item.amount > 0).sort(/* 按人民币金额从大到小排列资产分布项。 */ (left, right) => right.amount - left.amount), [displayAssets, exchangeRates]);
  const allocationSegments: AllocationSegment[] = allocationMode === "category"
    ? grouped.filter(/* 配置图不展示负债类别。 */ (item) => item.category !== "liability").map(/* 将类别汇总转换为分布图的名称、金额和颜色。 */ (item) => ({ key: item.category, label: categoryMeta[item.category].name, amount: item.amount, color: categoryMeta[item.category].color }))
    : assetAllocations.map(/* 将单项资产转换为分布图的名称、金额和颜色。 */ (item) => ({ key: String(item.asset.id), label: item.asset.name, amount: item.amount, color: item.color }));
  let allocationBefore = 0;
  const allocationGradient = assetsTotal > 0
    ? `conic-gradient(${allocationSegments.map(/* 累计各分布项的起止比例，生成环形图的颜色区间。 */ (item) => {
      const start = allocationBefore / assetsTotal * 100;
      allocationBefore += item.amount;
      return `${item.color} ${start}% ${allocationBefore / assetsTotal * 100}%`;
    }).join(",")})`
    : "#edf1ee";

  const holdings = useMemo(/* 先合并再筛选、分页。 */ () =>
    groupHoldings(displayAssets, currencyMeta, exchangeRates), [displayAssets, exchangeRates]);
  const [expanded,setExpanded]=useState<number|null>(null);
  const filtered = holdings.filter(/* 按类别筛选。 */ x=>activeFilter==="all" || x.category===activeFilter);
  const assetPageCount = Math.max(1, Math.ceil(filtered.length / ASSET_PAGE_SIZE));
  const currentAssetPage = Math.min(assetPage, assetPageCount - 1);
  const pagedAssets = filtered.slice(currentAssetPage * ASSET_PAGE_SIZE, currentAssetPage * ASSET_PAGE_SIZE + ASSET_PAGE_SIZE);
  const missingHistoricalRates = missingMarketRates(assets, marketRates, lookback * 365).length > 0;
  const historicalRateStatus = !marketChecked || marketPending || syncing ? "正在计算" : "年化暂不可用";
  const limitedHistoryCount = displayAssets.filter(/* 筛选历史价格覆盖不足的证券资产。 */ (asset) => asset.market_return?.historyLimited).length;
  const selectedMarket = selected ? displayAssets.find(/* 从最新展示资产中查找当前选中资产。 */ (asset) => asset.id === selected.id) ?? selected : null;
  const selectedCny = selectedMarket ? toCny(selectedMarket, exchangeRates) : 0;


  // refreshHistory 重新读取资产历史走势数据。
  async function refreshHistory() {
    try {
      const response = await fetch("/api/history?limit=3650");
      if (response.status === 401) {
        setUser(null);
        return;
      }
      if (!response.ok) throw new Error("history");
      const data = await response.json();
      setHistory(data.history ?? []);
    } catch {
      setToast("资产已保存，但历史走势读取失败");
    }
  }

  // addAsset 查询必要行情后新增资产，查价失败时在提交按钮旁保留提示。
  async function addAsset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setPriceError("");
    let readingMarket = false;
    try {
      const form = new FormData(event.currentTarget);
      const category = form.get("category") as Category;
      let rate = Number(form.get("annualRate")) || 0;
      let marketReturn: MarketReturnMeta | null = null;
      const code = String(form.get("code") || "").trim().toUpperCase();
      const quantityAsset = category === "stock" || category === "fund";
      const quantity = quantityAsset ? Number(form.get("quantity")) : undefined;
      if (code && ["stock", "fund", "money"].includes(category)) {
        readingMarket = true;
        const marketResponse = await fetch(`/api/market?code=${encodeURIComponent(code)}&category=${category}&days=${lookback * 365}`);
        const market = await marketResponse.json();
        if (!marketResponse.ok && quantityAsset) throw new Error(market.error || "暂时无法读取实时价格");
        if (marketResponse.ok) {
          if (market.annualReady === true) rate = Number(market.annualRate.toFixed(2));
          marketReturn = market as MarketReturnMeta;
        }
      }
      if (quantityAsset && (!marketReturn?.currentPrice || !marketReturn.priceCurrency)) throw new Error(marketReturn?.error || "暂时无法读取实时价格，请稍后重试");
      readingMarket = false;
      const inputAmount = quantityAsset ? quantity! * marketReturn!.currentPrice! : Number(form.get("amount"));
      const inputCurrency = quantityAsset ? marketReturn!.priceCurrency! : form.get("currency");
      const recordLabel = category === "liability" ? "负债" : "资产";
      const response = await fetch("/api/assets", {
        method: "POST",
        headers: mutationHeaders(),
        body: JSON.stringify({
          due_date: form.get("due_date") || "", debt_rate: Number(form.get("debt_rate")),
          name: form.get("name"), category, code, account_id: Number(form.get("account_id")),
          amount: inputAmount, quantity, currency: inputCurrency, annualRate: rate, note: form.get("note"),
        }),
      });
      const data = await response.json();
      if (response.status === 401) {
        setUser(null);
        return;
      }
      if (!response.ok) return setToast(data.error || "保存失败，请重试");
      setAssets(/* 把新建资产追加到最新持仓状态中。 */ (current) => [...current, data.asset]);
      if (marketReturn?.annualReady === true) setMarketRates(/* 将最新行情合并到现有缓存，保留其他证券的数据。 */ (current) => ({ ...current, [marketKey(category, code)]: marketReturn! }));
      await refreshHistory();
      setModalOpen(false);
      setToast(data.snapshot ? `${recordLabel}已加入总览，今日历史已更新` : `${recordLabel}已加入；汇率不完整，今日历史暂未更新`);
    } catch (error) {
      if (readingMarket) setPriceError(error instanceof Error ? error.message : "暂时无法读取实时价格");
      else setToast(error instanceof Error ? error.message : "保存失败，请检查本地服务后重试");
    } finally {
      setSaving(false);
    }
  }

  // syncMarketRates 由用户主动刷新已持仓证券的行情。
  async function syncMarketRates() {
    await loadMarketRates(lookback, true);
  }

  // refreshExchangeRates 刷新外币兑人民币汇率，异常收在总览图标内。
  async function refreshExchangeRates() {
    setExchangeLoading(true);
    try {
      // This action is explicitly user initiated, so ask the server to refresh
      // rather than merely returning a same-day cache entry.
      const response = await fetch("/api/exchange-rates?refresh=1");
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "读取最新汇率失败");
      setExchangeRates(data.rates);
      setExchangeDate(data.date);
      setExchangeStale(Boolean(data.stale));
      await refreshHistory();
      setExchangeError(data.stale ? "汇率缓存暂不可用" : "");
      if (!data.stale) setToast(`已读取 ${data.date} 的汇率缓存`);
    } catch (error) {
      setExchangeError(error instanceof Error ? error.message : "读取最新汇率失败");
    } finally {
      setExchangeLoading(false);
    }
  }

  // removeAsset 归档资产并同步刷新走势数据。
  async function removeAsset(asset: Asset) {
    const response = await fetch("/api/assets/archive", { method: "POST", headers: mutationHeaders(), body: JSON.stringify({ id: asset.id, version: asset.version }) });
    if (response.status === 401) {
      setUser(null);
      return;
    }
    const data = await response.json();
    if (!response.ok) return setToast(data.error || "归档失败，请重试");
    setAssets(/* 从最新持仓状态中移除已归档资产。 */ (current) => current.filter(/* 排除已经归档的资产记录。 */ (item) => item.id !== asset.id));
    await refreshHistory();
    setSelected(null);
    const recordLabel = asset.category === "liability" ? "负债" : "资产";
    setToast(data.snapshot ? `${recordLabel}已移除，今日历史已更新` : `${recordLabel}已移除，今日历史暂未更新`);
  }

  // updateAsset 保存修改后的资产，查价失败时在编辑表单内提示。
  async function updateAsset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    setUpdating(true);
    setPriceError("");
    let readingMarket = false;
    const form = new FormData(event.currentTarget);
    try {
      const quantityAsset = isQuantityAsset(selected);
      const quantity = quantityAsset ? Number(form.get("quantity")) : undefined;
      let currentPrice = selectedMarket?.market_return?.currentPrice;
      let currency = selected.currency;
      if (quantityAsset && selected.code) {
        readingMarket = true;
        const marketResponse = await fetch(`/api/market?code=${encodeURIComponent(selected.code)}&category=${selected.category}&days=${lookback * 365}`);
        const market = await marketResponse.json();
        if (!marketResponse.ok || !market.currentPrice || !market.priceCurrency) throw new Error(market.error || "暂时无法读取实时价格");
        readingMarket = false;
        currentPrice = market.currentPrice;
        currency = market.priceCurrency;
        setMarketRates(/* 将最新行情合并到现有缓存，保留其他证券的数据。 */ (current) => ({ ...current, [marketKey(selected.category, selected.code!)]: market }));
      }
      const response = await fetch("/api/assets", {
        method: "PATCH",
        headers: mutationHeaders(),
        body: JSON.stringify({
          id: selected.id, version: selected.version,
          due_date: form.get("due_date") ?? undefined,
          debt_rate: form.has("debt_rate") ? Number(form.get("debt_rate")) : undefined,
          annualRate: form.has("annualRate") ? Number(form.get("annualRate")) : undefined,
          amount: quantityAsset ? quantity! * currentPrice! : Number(form.get("amount")),
          quantity,
          currency: quantityAsset ? currency : form.get("currency"),
        }),
      });
      const data = await response.json();
      if (response.status === 401) {
        setUser(null);
        return;
      }
      if (!response.ok) return setToast(data.error || "修改失败，请重试");
      const updated = data.after as Asset;
      setAssets(/* 用接口返回的新记录替换同编号的资产，保留其他持仓。 */ (current) => current.map(/* 用接口返回的新记录替换同编号的资产，保留其他持仓。 */ (asset) => asset.id === updated.id ? updated : asset));
      setSelected(updated);
      await refreshHistory();
      const savedField = quantityAsset ? "持有数量" : selected.category === "liability" ? "负债信息" : "资产信息";
      setToast(data.snapshot ? `${savedField}已保存，今日历史已更新` : `${savedField}已保存，今日历史暂未更新`);
    } catch (error) {
      if (readingMarket) setPriceError(error instanceof Error ? error.message : "暂时无法读取实时价格");
      else setToast(error instanceof Error ? error.message : "修改失败，请重试");
    } finally {
      setUpdating(false);
    }
  }

  // logout 结束当前会话并清空前端状态。
  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    setUser(null);
    setAssets([]);
    setMarketRates({});
    setHistory([]);
    setAssetsLoading(false);
    setSelected(null);
    setExchangeRates({ CNY: 1 });
    setExchangeDate("");
  }

  if (authLoading) return <LoadingScreen label="正在打开本地账本…" />;
  if (!user) return <AuthScreen onAuthenticated={/* 认证成功后保存用户信息，并进入资产加载状态。 */ (authenticatedUser) => {
    setAssetsLoading(true);
    setUser(authenticatedUser);
  }} />;
  if (assetsLoading) return <LoadingScreen label="正在读取你的资产…" />;

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="#overview" aria-label="Asset Star 首页">
          <StarMapMark /><span>Asset Star</span>
        </a>
        <nav aria-label="主要导航">
          {navigationPages.map(/* 渲染独立页面入口，并标记当前所在页面。 */ page => <a key={page.hash} className={(inIncome ? "#income" : activeNav) === page.hash ? "nav-active" : ""} aria-current={(inIncome ? "#income" : activeNav) === page.hash ? "page" : undefined} href={page.hash}>{page.label}</a>)}
        </nav>
        <div className="header-actions">
          <div className="user-chip"><span className="avatar">{user.displayName.slice(0, 1)}</span><span className="user-meta"><strong>{user.displayName}</strong><small>{user.email}</small></span></div>
          <button className="logout-button" onClick={/* 打开数据导出选择窗口。 */ () => setExportOpen(true)}>数据导出</button>
          <button className="logout-button" onClick={logout}>退出</button>
        </div>
      </header>

      {exportOpen && <DataExport assets={assets} onClose={/* 关闭数据导出窗口。 */ () => setExportOpen(false)} onRestored={/* 恢复成功后稍作提示再重新加载页面，读取最新账本。 */ () => { window.setTimeout(() => window.location.reload(), 800); }} />}

      <section className="content" id="top">
        <div className="welcome-row">
          <div>
            <p className="eyebrow">{new Date().toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric", timeZone: "Asia/Shanghai" })} · {activePage.label}</p>
            <h1>{user.displayName}，{activePage.title}</h1>
          </div>
          {!inIncome && activeNav !== "#market" && activeNav !== "#freedom" && <button className="primary-button" onClick={/* 更新新增资产弹窗的显示状态。 */ () => {setInitialAccount(0);setModalOpen(true)}}><span>＋</span> 记录资产/负债</button>}
        </div>

        <section className="summary-grid" id="overview" hidden={activeNav !== "#overview"} aria-label="资产总览">
          <article className="total-card">
            <div className="card-label"><span>净资产 · 折合人民币</span></div>
            <div className="total-card-main">
              <div className="total-card-amount">
                <div className={`total-value${total < 0 ? " negative" : ""}`}>{missingExchangeRate ? "行情或汇率暂不可用" : money(total)}</div>
                <div className="net-worth-breakdown">
                  <span>总资产 <b>{missingExchangeRate ? "—" : money(assetsTotal)}</b></span>
                  <span>总负债 <b>{missingExchangeRate ? "—" : money(liabilitiesTotal > 0 ? -liabilitiesTotal : 0)}</b></span>
                </div>
                <div className="change-row">
                  <span className="change-pill">{assetCount} 项资产 · {liabilityCount} 项负债</span>
                  {!symbols.length ? <span>按账本估值汇总</span> : missingQuotes === null ? <span>正在读取证券价格…</span> : missingQuotes ? <span>沿用最近估值</span> : null}
                  {overviewError && activeNav === "#overview" && <MarketError label="查看行情与汇率异常" message={overviewError} />}
                </div>
              </div>
            </div>
            <div className="mini-stats">
              <div><span>可产生收益</span><strong>{missingExchangeRate ? "等待汇率" : money(assetsTotal - (grouped.find(/* 查找固定资产分组，用于显示固定资产总额。 */ (g) => g.category === "fixed")?.amount || 0))}</strong></div>
              <div><span>组合历史年化（近{lookback}年）</span><strong>{missingExchangeRate ? "等待汇率" : missingHistoricalRates ? historicalRateStatus : `${weightedRate.toFixed(2)}%`}</strong><small className="portfolio-rate-note">{limitedHistoryCount ? `其中 ${limitedHistoryCount} 项历史不足` : null}</small></div>
            </div>
          <div className="sync-row">
            <label>历史年化区间<select value={lookback} onChange={/* 切换历史收益区间并重新读取行情。 */ (event) => { setLookback(Number(event.target.value)); setMarketChecked(false); }}><option value="1">近1年</option><option value="3">近3年</option><option value="5">近5年</option><option value="10">近10年</option></select></label>
            <button onClick={syncMarketRates} disabled={syncing}>{syncing ? "读取中…" : "刷新价格与收益率"}</button>
          </div>
          </article>

          <article className="allocation-card">
            <div className="card-heading"><div><h2>资产配置</h2></div><div className="allocation-switch" aria-label="资产配置展示方式"><button className={allocationMode === "category" ? "active" : ""} onClick={/* 更新资产分布的展示方式。 */ () => setAllocationMode("category")}>按类别</button><button className={allocationMode === "asset" ? "active" : ""} onClick={/* 更新资产分布的展示方式。 */ () => setAllocationMode("asset")}>按资产</button></div></div>
            <div className="allocation-body">
              {!missingExchangeRate ? <div className="donut" style={{ background: allocationGradient }}>
                <div className="donut-center"><strong>{allocationSegments.length}</strong><span>{allocationMode === "category" ? "类资产" : "项资产"}</span></div>
              </div> : <div className="unavailable-state">等待完整汇率后显示配置</div>}
              {!missingExchangeRate && <div className={`allocation-list${allocationMode === "asset" ? " detailed" : ""}`}>
                {allocationSegments.map(/* 渲染资产分布项的交互按钮，允许筛选类别或选择资产。 */ (item) => <button key={item.key} title={item.label} onClick={/* 更新资产类别筛选与选中的资产。 */ () => {
                  if (allocationMode === "category") {
                    setAccountMode(false);setActiveFilter(item.key as Category);
                    setAssetPage(0);
                    window.location.hash = "#assets";
                  }
                  else setSelected(assetAllocations.find(/* 根据分布图选项找到对应的资产。 */ (allocation) => String(allocation.asset.id) === item.key)?.asset ?? null);
                  }}>
                  <span className="legend-dot" style={{ background: item.color }} />
                  <span>{item.label}<small>{money(item.amount)}</small></span><strong>{assetsTotal > 0 ? (item.amount / assetsTotal * 100).toFixed(1) : "0.0"}%</strong>
                </button>)}
              </div>}
            </div>
          </article>
          <aside className="exchange-panel" aria-label="人民币、美元、港元双向汇率" aria-live="polite">
            <div className="exchange-heading">
              <span className="exchange-panel-title">{exchangeDate && !exchangeOutdated ? "今日汇率" : "最新可用汇率"}</span>
              <button className={`exchange-status${exchangeOutdated ? " stale" : ""}`} onClick={refreshExchangeRates} disabled={exchangeLoading}>{exchangeLoading ? "正在读取汇率…" : exchangeDate ? `${exchangeDate}${exchangeOutdated ? " · 旧数据" : ""} · 刷新汇率` : "读取汇率缓存"}</button>
            </div>
            {exchangePairs(exchangeRates).map(/* 展示每组货币的正向和反向汇率，缺失数据时显示等待状态。 */ ({ base, quote, forward, reverse }) => <div className="exchange-pair" key={`${base}-${quote}`}>
              <strong>{base === "HKD" ? "港元" : currencyMeta[base]} ↔ {quote === "HKD" ? "港元" : currencyMeta[quote]}</strong>
              {forward === null || reverse === null ? <span>等待汇率</span> : <><span>1 {base} = {forward.toFixed(4)} {quote}</span><span>1 {quote} = {reverse.toFixed(4)} {base}</span></>}
            </div>)}
          </aside>
        </section>

        {(activeNav==="#overview" || activeNav==="#assets") && <Terms key={activeNav} assets={assets} overview={activeNav==="#overview"} edit={setSelected}/>}
        {inIncome && <section className="salary-page" aria-label="收入">
          <div className="income-tabs" aria-label="收入视图">
            {[["#income","收入概览"],["#salary","薪资日历"],["#payslips","工资单"],["#savings","储蓄计划"],["#income-settings","收入设置"]].map(
              /* 保留旧日历地址及浏览器前进后退。 */ ([hash,label]) =>
                <a key={hash} href={hash} aria-current={activeNav === hash ? "page" : undefined}>{label}</a>
            )}
          </div>
          <SalaryCalendarPage key={user.id} tab={activeNav} onBook={/* 到账后同步资产及历史。 */ book=>{
            if(activeUserId.current===user.id){setAssets(book.assets);void refreshHistory()}
          }} onUnauthorized={/* 会话过期时退出。 */ () => setUser(null)} />
        </section>}

        {activeNav === "#freedom" && <Freedom key={user.id} assets={displayAssets} rates={exchangeRates} meta={categoryMeta} money={money} stale={exchangeOutdated} />}
        {activeNav === "#market" && <MarketCenter key={user.id} />}
        <div hidden={activeNav !== "#history"}>
          <HistorySection key={user.id} history={history} />
        </div>

        <section className="assets-section" id="assets" hidden={activeNav !== "#assets"} aria-label="我的资产">
          <div className="section-heading"><h2>我的资产</h2><div className="section-actions"><span>{accountMode ? assets.length : holdings.length} 项记录</span></div></div>
          <div className="ab-hero"><div><span>净资产</span><strong className={total < 0 ? "negative" : ""}>{missingExchangeRate ? "等待汇率" : money(total)}</strong><small>总资产 {missingExchangeRate ? "—" : money(assetsTotal)} · 总负债 {missingExchangeRate ? "—" : money(liabilitiesTotal > 0 ? -liabilitiesTotal : 0)}</small></div></div>
          <div className="account-mode" aria-label="资产视图">
            {["按类别","按账户"].map(/* 选择查看维度，复用同一账本。 */(text,i)=><button key={text} aria-pressed={accountMode===Boolean(i)} onClick={/* 只保存当前用户的浏览偏好。 */()=>{setAccountMode(Boolean(i));localStorage.setItem("assets-mode-"+user.id,i?"accounts":"categories")}}>{text}</button>)}
          </div>
          {accountMode ? activeNav==="#assets"&&<Accounts key={user.id} assetsKey={assets.map(/* 同步原表单的修改和归档。 */x=>x.id+"-"+x.version).join(",")+"-"+exchangeDate}
            onAdd={/* 默认归入用户正在查看的账户。 */id=>{setInitialAccount(id);setModalOpen(true)}}
            onEdit={/* 通过已有持仓表单编辑或归档资产。 */x=>setSelected(x)}
            onUpdate={/* 更新总览和历史，忽略旧账号的迟到响应。 */book=>{
              if(activeUserId.current!==user.id)return;
              setAssets(book.assets);void refreshHistory();
            }}
          /> : <>
          <div className="filter-row">
            <button className={activeFilter === "all" ? "active" : ""} onClick={/* 更新资产类别筛选与资产列表页码。 */ () => { setActiveFilter("all"); setAssetPage(0); }}>全部</button>
            {(Object.keys(categoryMeta) as Category[]).map(/* 为每个资产类别渲染筛选按钮。 */ (category) => <button className={activeFilter === category ? "active" : ""} key={category} onClick={/* 更新资产类别筛选与资产列表页码。 */ () => { setActiveFilter(category); setAssetPage(0); }}>{categoryMeta[category].name}</button>)}
          </div>
          <div className="asset-list">
            {filtered.length === 0 && <div className="empty-assets"><span>＋</span><h3>{activeFilter === "all" ? "账本还是空的" : activeFilter === "liability" ? "还没有负债记录" : `还没有${categoryMeta[activeFilter as Category].name}资产`}</h3><p>从记录第一项资产或负债开始，慢慢建立属于你的全资产视图。</p><button className="primary-button" onClick={/* 更新新增资产弹窗的显示状态。 */ () => {setInitialAccount(0);setModalOpen(true)}}>记录第一项</button></div>}
            {pagedAssets.map(/* 渲染资产分布项的交互按钮，允许筛选类别或选择资产。 */ (asset) => {
              const meta = categoryMeta[asset.category];
              const cnyAmount = toCny(asset, exchangeRates);
              const signedAmount = asset.category === "liability" ? -asset.amount : asset.amount;
              const signedCnyAmount = asset.category === "liability" ? -cnyAmount : cnyAmount;
              const noReturn = asset.category === "fixed" || asset.category === "liability";
              const missingRate = !exchangeRates[asset.currency];
              return <div key={asset.id}><button className="asset-row" aria-expanded={asset.parts.length>1 ? expanded===asset.id : undefined} onClick={/* 合并行展开后逐笔编辑。 */ () => asset.parts.length===1 ? setSelected(asset.parts[0]) : setExpanded(expanded===asset.id ? null : asset.id)}>
                <span className="asset-icon" style={{ background: `${meta.color}18`, color: meta.color }}>{meta.short}</span>
                <span className="asset-main"><strong>{asset.name}</strong><small>{meta.name}{asset.code ? ` · ${asset.code}` : ""}{asset.quantity ? ` · ${quantityText(asset.quantity)} ${asset.category === "stock" ? "股" : "份"}` : ""}</small></span>
                <span className="asset-rate">
                  <small>{noReturn ? "不计收益" : "历史/输入年化"}</small>
                  <strong className={asset.annual_rate < 0 ? "negative" : ""}>{noReturn || asset.missing ? "—" : needsMarketRate(asset) && !asset.market_return ? historicalRateStatus : `${asset.annual_rate.toFixed(2)}%`}</strong>
                  {asset.market_return && <em className={asset.market_return.historyLimited ? "asset-rate-note limited" : "asset-rate-note"}>{asset.market_return?.stale ? "旧数据 · " : ""}{asset.market_return?.historyLimited ? <>历史不足，使用 {asset.market_return.actualDays} 天的数据计算</> : `数据截至 ${asset.market_return.endDate}`}</em>}
                </span>
                <span className="asset-amount"><strong className={signedAmount < 0 ? "negative" : ""}>{asset.missing ? "等待汇率" : originalMoney(signedAmount, asset.currency)}</strong><small>{!asset.missing && <>{asset.quantity && asset.liveQuote ? `${quantityText(asset.quantity)} × ${priceText(asset.liveQuote.price, asset.currency)}` : asset.currency === "CNY" ? "人民币" : missingRate ? "等待汇率" : `≈ ${money(signedCnyAmount)} · ${currencyMeta[asset.currency]}`}{asset.category !== "liability" && !missingExchangeRate && assetsTotal > 0 && cnyAmount ? ` · ${(cnyAmount / assetsTotal * 100).toFixed(1)}%` : ""}</>}</small></span>
                <span className="chevron">›</span>
              </button>
              {asset.parts.length>1 && expanded===asset.id && asset.parts.map(/* 按原记录打开详情。 */ (part,i)=><button className="holding-part" key={part.id} onClick={/* 选择单笔持仓。 */ ()=>setSelected(part)}><span>{asset.name} · 第 {i+1} 笔{part.quantity!=null && " · "+quantityText(part.quantity)}</span><b>{originalMoney(part.category === "liability" ? -part.amount : part.amount, part.currency)} ›</b></button>)}
              </div>;
            })}
          </div>
          {assetPageCount > 1 && <div className="asset-pagination">
            <button type="button" onClick={/* 更新资产列表页码。 */ () => setAssetPage(/* 限制翻页范围，计算上一页或下一页的有效页码。 */ (page) => Math.max(0, page - 1))} disabled={currentAssetPage === 0}>上一页</button>
            <span>第 {currentAssetPage + 1} / {assetPageCount} 页</span>
            <button type="button" onClick={/* 更新资产列表页码。 */ () => setAssetPage(/* 限制翻页范围，计算上一页或下一页的有效页码。 */ (page) => Math.min(assetPageCount - 1, page + 1))} disabled={currentAssetPage >= assetPageCount - 1}>下一页</button>
          </div>}
          </>}
        </section>
      </section>

      <footer><span><b>Asset Star</b> · 看清资产，也看见时间的力量</span><span>数据仅作个人资产记录与测算参考</span></footer>

      {modalOpen && <div className="modal-backdrop" onMouseDown={/* 仅点击遮罩本身时关闭弹窗，避免弹窗内部点击触发关闭。 */ (event) => event.target === event.currentTarget && setModalOpen(false)}>
        <section className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <button className="modal-close" onClick={/* 更新新增资产弹窗的显示状态。 */ () => setModalOpen(false)} aria-label="关闭">×</button>
          <span className="card-kicker">新增记录</span><h2 id="modal-title">把一项资产或负债放进账本</h2><p>股票按股数、基金按份数记录，市值会读取最新价格自动计算；负债按固定金额计入并自动从净资产扣除。</p>
          <AssetForm onSubmit={addAsset} saving={saving} initialAccount={initialAccount} priceError={priceError} />
        </section>
      </div>}

      {selectedMarket && <div className="modal-backdrop" onMouseDown={/* 仅点击遮罩本身时关闭弹窗，避免弹窗内部点击触发关闭。 */ (event) => event.target === event.currentTarget && setSelected(null)}>
        <aside className="detail-panel" role="dialog" aria-modal="true">
          <button className="modal-close" onClick={/* 更新选中的资产。 */ () => setSelected(null)} aria-label="关闭">×</button>
          <span className="asset-icon large" style={{ background: `${categoryMeta[selectedMarket.category].color}18`, color: categoryMeta[selectedMarket.category].color }}>{categoryMeta[selectedMarket.category].short}</span>
          <span className="card-kicker">{categoryMeta[selectedMarket.category].name}</span><h2>{activeNav === "#assets" && !accountMode && selectedMarket.category!=="deposit" ? holdings.find(/* 对单笔详情沿用合并行名称。 */ row=>row.parts.some(part=>part.id===selectedMarket.id))?.name ?? selectedMarket.name : selectedMarket.name}</h2>{(activeNav !== "#assets" || accountMode) && <p>{selectedMarket.note || "暂无备注"}</p>}
          {selectedMarket.category==="liability" && <RepayForm key={selectedMarket.id+"-"+selectedMarket.version} debt={selectedMarket} assets={assets}
            onLogout={/* 仅处理当前会话。 */ ()=>{if(activeUserId.current===user.id)setUser(null)}}
            onDone={/* 同步两边余额并移除已结清的记录。 */ rows=>{
              if(activeUserId.current!==user.id)return;
              const changed=new Map(rows.map(/* 按编号对应还款后的记录。 */ a=>[a.id,a]));
              setAssets(/* 保留本次还款以外的更新。 */ current=>current.map(/* 替换余额。 */ a=>changed.get(a.id)??a).filter(/* 排除已归档项。 */ a=>!a.archived_at));
              setSelected(null);void refreshHistory();setToast("还款已登记，可在账户变更记录查看");
            }}/>}
          <form className="asset-edit-form" key={`${selectedMarket.id}-${selectedMarket.version}`} onSubmit={updateAsset}>
            <div className="edit-heading"><strong>{selectedMarket.category === "liability" ? "修改负债" : "修改资产"}</strong><span>{isQuantityAsset(selectedMarket) ? "修改数量后按最新价格重新计算市值" : selectedMarket.category === "liability" ? "直接校正余额不会扣减存款" : selectedMarket.category === "deposit" ? "更新续存或转活期后的余额和利率" : "仅可修改币种和当前市值"}</span></div>
            {isQuantityAsset(selectedMarket)
              ? <label><span>持有{selectedMarket.category === "stock" ? "股数" : "份数"}</span><input required name="quantity" type="number" min="0.00000001" step="any" defaultValue={selectedMarket.quantity ?? ""} /></label>
              : <div className="form-two"><label><span>计价币种</span><select name="currency" defaultValue={selectedMarket.currency}>{(Object.keys(currencyMeta) as Currency[]).map(/* 为币种或资产类别渲染下拉选项。 */ (code) => <option value={code} key={code}>{currencyMeta[code]} · {code}</option>)}</select></label><label><span>{selectedMarket.category === "liability" ? "负债金额" : "当前市值"}</span><input required name="amount" type="number" min="0.01" step="0.01" defaultValue={(selectedMarket.amount / 100).toFixed(2)} /></label></div>}
            <TermFields category={selectedMarket.category} asset={selectedMarket}/>
            <div className="asset-submit-row">
              <button className="save-edit-button" disabled={updating}>{updating ? "正在保存…" : "保存修改"}</button>
              {priceError && <MarketError label="查看实时价格异常" message={priceError} />}
            </div>
          </form>
          <dl>{selectedMarket.quantity && <div><dt>持有数量</dt><dd>{quantityText(selectedMarket.quantity)} {selectedMarket.category === "stock" ? "股" : "份"}</dd></div>}{selectedMarket.liveQuote && <div><dt>最新价格</dt><dd>{priceText(selectedMarket.liveQuote.price, selectedMarket.currency)} · {selectedMarket.liveQuote.date}</dd></div>}{(selectedMarket.currency !== "CNY" || selectedMarket.category === "liability") && <div><dt>{selectedMarket.category === "liability" ? "计入净资产" : "折合人民币"}</dt><dd>{exchangeRates[selectedMarket.currency] ? money(selectedMarket.category === "liability" ? -selectedCny : selectedCny) : "等待汇率"}</dd></div>}<div><dt>历史/输入年化</dt><dd>{selectedMarket.category === "fixed" || selectedMarket.category === "liability" ? "不计收益" : needsMarketRate(selectedMarket) && !selectedMarket.market_return ? historicalRateStatus : `${selectedMarket.annual_rate.toFixed(2)}%`}</dd></div>{selectedMarket.code && <div><dt>资产代码</dt><dd>{selectedMarket.code}</dd></div>}{selectedMarket.market_return && <><div><dt>请求历史区间</dt><dd>{selectedMarket.market_return.requestedDays} 天</dd></div><div><dt>实际行情区间</dt><dd>{selectedMarket.market_return.startDate} 至 {selectedMarket.market_return.endDate} · {selectedMarket.market_return.actualDays} 天</dd></div><div><dt>行情缓存日期</dt><dd>{selectedMarket.market_return.calculationDate}{selectedMarket.market_return.stale ? " · 旧数据" : ""}</dd></div></>}</dl>
          <button className="danger-button" onClick={/* 提交当前资产的归档操作，并更新持仓展示。 */ () => removeAsset(selectedMarket)}>归档这项记录</button>
        </aside>
      </div>}

      {toast && <div className="toast" role="status">{toast}</div>}
    </main>
  );
}

const HISTORY_CHART_WIDTH = 680;
const HISTORY_CHART_HEIGHT = 240;
const HISTORY_CHART_PADDING_X = 34;
const HISTORY_CHART_PADDING_Y = 28;

const HistorySection = memo(/* 绘制净资产走势和区间填色，表格按时间倒序展示每日变动。 */ function HistorySection({ history: all }: /* 定义历史图表组件接收的快照列表。 */ { history: HistoryEntry[] }) {
  const [{from,to},setRange] = useState(/* 默认最近七个自然日。 */ () => recentWeek());
  const history=useMemo(/* 包含起止日，图表与明细共用范围。 */ ()=>all.filter(
    /* 空日期表示不限制该端。 */ x=>(!from || x.snapshot_date>=from) && (!to || x.snapshot_date<=to)
  ),[all,from,to]);
  const startDate = from || history[0]?.snapshot_date || "";
  const endDate = to || history.at(-1)?.snapshot_date || "";
  const { rows, min, max, points, path, totalChange } = useMemo(/* 缓存历史变化、平滑曲线和金额上下界，供表格与走势图复用。 */ () => {
    const rows = history.map(/* 比较相邻快照，计算可见历史记录的金额变化。 */ (entry, index) => {
      const previous = history[index - 1];
      const change = previous ? entry.total_cny - previous.total_cny : null;
      const changeRate = previous && previous.total_cny > 0 ? (change! / previous.total_cny) * 100 : null;
      return { ...entry, change, changeRate };
    });
    const values = history.map(/* 提取全部历史净资产，用于确定图表纵轴范围。 */ (entry) => entry.total_cny);
    const min = values.length ? Math.min(...values) : 0;
    const max = values.length ? Math.max(...values) : 0;
    const start = Date.parse(startDate);
    const span = Math.max(1, Date.parse(endDate) - start);
    const points = history.map(/* 按区间内实际天数定位，缺少快照的日期保留间距。 */ entry => {
      const fraction = (Date.parse(entry.snapshot_date) - start) / span;
      const x = HISTORY_CHART_PADDING_X + fraction * (HISTORY_CHART_WIDTH - HISTORY_CHART_PADDING_X * 2);
      const y = HISTORY_CHART_PADDING_Y + (max === min ? 0.5 : (max - entry.total_cny) / (max - min)) * (HISTORY_CHART_HEIGHT - HISTORY_CHART_PADDING_Y * 2);
      return { x, y };
    });
    const latestHistory = history[history.length - 1];
    const totalChange = history.length > 1 ? latestHistory.total_cny - history[0].total_cny : 0;
    return { rows, min, max, points, path: historyPath(points), totalChange };
  }, [history,startDate,endDate]);

  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const point = hoverIndex === null ? null : points[hoverIndex];
  const entry = hoverIndex === null ? null : history[hoverIndex];

  // 按实际显示宽度换算指针横坐标，无需精确命中曲线。
  function inspectHistory(event: React.PointerEvent<SVGSVGElement>) {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - left) / width * HISTORY_CHART_WIDTH;
    setHoverIndex(nearestHistoryIndex(x,points));
  }

  // 指针离开图表时隐藏提示和参考线。
  function clearHistoryHover() {
    setHoverIndex(null);
  }

  return <section className="history-section" id="history">
    <div className="section-heading history-heading">
      <h2>净资产走势</h2>
      <span className="history-count">共 {history.length} 天记录</span>
    </div>
    <div className="history-range">
      <label>开始日期<input type="date" value={from} max={to || undefined} onChange={/* 更新起始日期。 */ e=>{setRange({from:e.target.value,to});clearHistoryHover()}}/></label>
      <label>结束日期<input type="date" value={to} min={from || undefined} onChange={/* 更新截止日期。 */ e=>{setRange({from,to:e.target.value});clearHistoryHover()}}/></label>
      <button onClick={/* 恢复默认时间。 */ ()=>{setRange(recentWeek());clearHistoryHover()}}>最近7天</button>
      <button onClick={/* 清除筛选。 */ ()=>{setRange({from:"",to:""});clearHistoryHover()}}>全部时间</button>
    </div>
    {from && to && from>to ? <p role="alert">开始日期不能晚于结束日期</p> : !history.length && all.length ? <p>所选时间内没有记录</p> : history.length === 0 ? <div className="history-empty"><strong>还没有历史记录</strong><span>新增、修改或归档资产或负债后，这里会保存当天最后一次净资产。</span></div> : <>
      {history.length >= 2 ? <div className="history-chart-grid">
        <div className="history-chart" aria-label="历史净资产曲线图">
          <div className="history-chart-labels"><span>{money(max)}</span><span>{money(min)}</span></div>
          <div className="history-plot">
            <svg preserveAspectRatio="none" onPointerEnter={inspectHistory} onPointerMove={inspectHistory}
              onPointerLeave={clearHistoryHover} onPointerCancel={clearHistoryHover}
              viewBox={`0 0 ${HISTORY_CHART_WIDTH} ${HISTORY_CHART_HEIGHT}`} role="img" aria-label="按日期排列的历史净资产走势">
              <line x1={HISTORY_CHART_PADDING_X} y1={HISTORY_CHART_PADDING_Y} x2={HISTORY_CHART_WIDTH - HISTORY_CHART_PADDING_X} y2={HISTORY_CHART_PADDING_Y} />
              <line x1={HISTORY_CHART_PADDING_X} y1={HISTORY_CHART_HEIGHT / 2} x2={HISTORY_CHART_WIDTH - HISTORY_CHART_PADDING_X} y2={HISTORY_CHART_HEIGHT / 2} />
              <line x1={HISTORY_CHART_PADDING_X} y1={HISTORY_CHART_HEIGHT - HISTORY_CHART_PADDING_Y} x2={HISTORY_CHART_WIDTH - HISTORY_CHART_PADDING_X} y2={HISTORY_CHART_HEIGHT - HISTORY_CHART_PADDING_Y} />
              <defs>
                <linearGradient id="history-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop stopColor="var(--green)" stopOpacity=".18" />
                  <stop offset="1" stopColor="var(--green)" stopOpacity=".01" />
                </linearGradient>
              </defs>
              <path className="history-area" d={`${path} V${HISTORY_CHART_HEIGHT} H${points[0].x} Z`} />
              <path d={path} />
              {point && <line className="history-guide" x1={point.x} x2={point.x} y1={HISTORY_CHART_PADDING_Y} y2={HISTORY_CHART_HEIGHT - HISTORY_CHART_PADDING_Y} />}
            </svg>
            {point && entry && <div className="history-marker" style={{
              left: `${point.x / HISTORY_CHART_WIDTH * 100}%`,
              top: `${point.y / HISTORY_CHART_HEIGHT * 100}%`,
            }}>
              <div className="history-tooltip" style={{
                [point.x > HISTORY_CHART_WIDTH / 2 ? "right" : "left"]: 12,
                [point.y > HISTORY_CHART_HEIGHT / 2 ? "bottom" : "top"]: 8,
              }}>
                {entry.snapshot_date}
                <strong>{money(entry.total_cny, 2)}</strong>
              </div>
            </div>}
          </div>
          <div className="history-axis"><span>{startDate}</span><span>{endDate}</span></div>
        </div>
        <div className="history-summary">
          <span>最新净资产</span><strong>{money(history[history.length - 1].total_cny)}</strong>
          <small>区间变化</small><b className={totalChange < 0 ? "negative" : "positive"}>{totalChange > 0 ? "+" : ""}{money(totalChange)}</b>
        </div>
      </div> : <div className="history-empty compact"><strong>{history[0].snapshot_date} · 仅一条记录</strong><span>至少需要两条记录才能显示走势。</span></div>}
      <div className="history-table-wrap">
        <table className="history-table">
          <thead><tr><th>日期</th><th>净资产</th><th>较上次</th><th>变化率</th></tr></thead>
          <tbody>{[...rows].reverse().map(/* 按最新日期优先渲染历史金额及变动记录。 */ (row) => <tr key={row.snapshot_date}>
            <td>{row.snapshot_date}</td><td>{money(row.total_cny)}</td>
            <td className={row.change === null ? "" : row.change < 0 ? "negative" : "positive"}>{row.change === null ? "—" : `${row.change > 0 ? "+" : ""}${money(row.change)}`}</td>
            <td className={row.changeRate === null ? "" : row.changeRate < 0 ? "negative" : "positive"}>{row.changeRate === null ? "—" : `${row.changeRate > 0 ? "+" : ""}${row.changeRate.toFixed(2)}%`}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </>}
  </section>;
});

// AssetForm 渲染新增资产的表单、类别关联字段及查价提示。
function AssetForm({ onSubmit, saving, initialAccount, priceError }: /* 定义资产表单的提交回调、保存状态与查价错误。 */ { onSubmit: (event: FormEvent<HTMLFormElement>) => void; saving: boolean; initialAccount: number; priceError: string }) {
  const [category, setCategory] = useState<Category>("stock");
  const [currency, setCurrency] = useState<Currency>("CNY");
  const needsCode = ["stock", "fund", "money"].includes(category);
  const quantityAsset = category === "stock" || category === "fund";
  const needsRate = category === "housing";
  return <form className="asset-form" onSubmit={onSubmit}>
    <AccountPicker initial={initialAccount} />
    <label><span>资产/负债类型</span><select name="category" value={category} onChange={/* 更新新增资产类别。 */ (event) => setCategory(event.target.value as Category)}>{(Object.keys(categoryMeta) as Category[]).map(/* 为币种或资产类别渲染下拉选项。 */ (key) => <option value={key} key={key}>{categoryMeta[key].name}</option>)}</select></label>
    <label><span>资产名称</span><input required name="name" placeholder={category === "liability" ? "例如：房贷" : category === "deposit" ? "例如：一年期存款" : category === "fixed" ? "例如：自住房产" : "例如：沪深300指数基金"} /></label>
    {needsCode && <label><span>{category === "stock" ? "股票代码" : "基金代码"}</span><input required name="code" inputMode="text" autoCapitalize="characters" placeholder="例如 510300、QQQ、VOO" maxLength={16} onChange={/* 更新资产币种。 */ (event) => {
      const code = event.target.value.trim();
      if (/^[a-z][a-z0-9.-]*$/i.test(code)) setCurrency("USD");
      else if (/^\d{6}$/.test(code)) setCurrency("CNY");
    }} /><small>支持国内 6 位代码和美股代码；QQQ 等美股代码会自动选择美元，也可手动修改</small></label>}
    {quantityAsset
      ? <label><span>持有{category === "stock" ? "股数" : "份数"}</span><input required name="quantity" type="number" min="0.00000001" step="any" placeholder={category === "stock" ? "例如 100.5" : "例如 1250.75"} /><small>支持小数；保存时会读取最新价格并自动计算当前市值和计价币种</small></label>
      : <div className="form-two"><label><span>计价币种</span><select name="currency" value={currency} onChange={/* 更新资产币种。 */ (event) => setCurrency(event.target.value as Currency)}>{(Object.keys(currencyMeta) as Currency[]).map(/* 为币种或资产类别渲染下拉选项。 */ (code) => <option value={code} key={code}>{currencyMeta[code]} · {code}</option>)}</select></label><label><span>{category === "liability" ? "负债金额" : "当前市值"}（{currency}）</span><input required name="amount" type="number" min="0.01" step="0.01" placeholder={currency === "CNY" ? "100000" : "10000"} />{category === "liability" && <small>按正数填写，保存后自动从净资产扣除</small>}</label></div>}
    <TermFields key={category} category={category}/>
    {needsRate && <label><span>年利率（%）</span><input required name="annualRate" type="number" step="0.01" min="0" placeholder="2.60" /></label>}
    <label><span>备注</span><input name="note" placeholder={category === "liability" ? "可选，例如贷款银行" : "可选，例如用途"} /></label>
    <div className="asset-submit-row">
      <button className="primary-button submit" disabled={saving}>{saving ? "正在保存…" : "确认记录"}</button>
      {priceError && <MarketError label="查看实时价格异常" message={priceError} />}
    </div>
  </form>;
}

// LoadingScreen 在数据或登录状态加载时展示占位界面。
function LoadingScreen({ label }: /* 定义加载画面显示的提示文本。 */ { label: string }) {
  return <main className="loading-screen"><div className="loading-mark">复</div><div className="loading-line"><span /></div><p>{label}</p></main>;
}

// AuthScreen 提供登录和注册入口，并将成功后的用户交给父组件。
function AuthScreen({ onAuthenticated }: /* 定义认证成功后向上层传递用户资料的回调。 */ { onAuthenticated: (user: User) => void }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  // submit 提交登录或注册表单。
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch(`/api/auth/${mode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(mode === "register" ? { displayName: form.get("displayName") } : {}),
          email: form.get("email"),
          password: form.get("password"),
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(data.error || (mode === "login" ? "登录失败" : "注册失败"));
        return;
      }
      onAuthenticated(data.user);
    } catch {
      setError("本地服务连接失败，请确认项目仍在运行");
    } finally {
      setSubmitting(false);
    }
  }

  // changeMode 切换登录与注册模式，并重置提示信息。
  function changeMode(next: "login" | "register") {
    setMode(next);
    setError("");
  }

  return <main className="auth-page">
    <section className="auth-story">
      <a className="brand auth-brand" href="#" aria-label="Asset Star"><StarMapMark /><span>Asset Star</span></a>
      <div className="auth-copy"><span className="auth-overline">你的本地资产账本</span><h1>让每一笔资产<br/>都有自己的位置。</h1><p>记录、整理、推演。所有账户与资产数据只保存在这台设备的本地 SQLite 数据库中。</p></div>
      <div className="auth-preview" aria-hidden="true">
        <div className="auth-preview-head"><span>资产组合</span><span>本地保存</span></div>
        <strong>¥ 1,326,800</strong>
        <div className="auth-growth"><i style={{ height: "28%" }}/><i style={{ height: "39%" }}/><i style={{ height: "48%" }}/><i style={{ height: "63%" }}/><i style={{ height: "82%" }}/></div>
        <div className="auth-preview-foot"><span>股票 · 基金 · 存款</span><b>预计稳步增长</b></div>
      </div>
      <p className="auth-local-note"><span>✓</span> 无 MySQL　<span>✓</span> 无云端用户库　<span>✓</span> 密码加盐哈希</p>
    </section>

    <section className="auth-panel">
      <div className="auth-card">
        <span className="card-kicker">欢迎使用 Asset Star</span>
        <h2>{mode === "login" ? "登录你的本地账本" : "创建一个本地账户"}</h2>
        <p>{mode === "login" ? "使用本机注册的邮箱与密码继续。" : "账户只在这台设备上有效，不会发送到云端。"}</p>
        <div className="auth-tabs"><button className={mode === "login" ? "active" : ""} onClick={/* 切换登录或注册模式，并由模式切换函数重置提示。 */ () => changeMode("login")}>登录</button><button className={mode === "register" ? "active" : ""} onClick={/* 切换登录或注册模式，并由模式切换函数重置提示。 */ () => changeMode("register")}>注册</button></div>
        <form className="auth-form" onSubmit={submit}>
          {mode === "register" && <label><span>昵称</span><input name="displayName" required minLength={2} maxLength={40} autoComplete="nickname" placeholder="怎么称呼你" /></label>}
          <label><span>邮箱</span><input name="email" required type="email" autoComplete="email" placeholder="name@example.com" /></label>
          <label><span>密码</span><input name="password" required type="password" minLength={8} maxLength={128} autoComplete={mode === "login" ? "current-password" : "new-password"} placeholder={mode === "login" ? "输入密码" : "至少 8 个字符"} /></label>
          {error && <div className="auth-error" role="alert">{error}</div>}
          <button className="primary-button auth-submit" disabled={submitting}>{submitting ? "请稍候…" : mode === "login" ? "登录" : "创建账户"}</button>
        </form>
        <p className="auth-switch">{mode === "login" ? "还没有本地账户？" : "已经有账户？"}<button onClick={/* 切换登录或注册模式，并由模式切换函数重置提示。 */ () => changeMode(mode === "login" ? "register" : "login")}>{mode === "login" ? "立即注册" : "返回登录"}</button></p>
      </div>
    </section>
  </main>;
}
