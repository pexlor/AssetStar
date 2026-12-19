import type { Asset } from "./Dashboard";

// LiveQuote 保存行情源返回的原币单价、币种及报价日期。
export type LiveQuote = { price: number; currency: Asset["currency"]; date: string };

// valueHolding 将持有数量乘以原币单价，按账本精度舍入到分。
export function valueHolding(asset: Asset, quote?: LiveQuote): Asset {
  if (!quote || !asset.quantity || (asset.category !== "fund" && asset.category !== "stock")) return asset;
  const amount = Math.round(asset.quantity * quote.price * 100);
  if (!Number.isSafeInteger(amount) || amount <= 0) return asset;
  return { ...asset, amount, currency: quote.currency, liveQuote: quote };
}

// pollQuotes 立即请求一次，此后按指定间隔（默认三秒）请求最新价格，清理时取消未完成的读取。
export function pollQuotes(apply: (quotes: Record<string, LiveQuote>) => void, unauthorized: () => void, intervalMs = 3000) {
  let pending: AbortController | undefined;
  let stopped = false;
  // refresh 防止慢请求重叠，失败时以空结果通知界面沿用旧估值。
  async function refresh() {
    if (pending || stopped) return;
    const controller = new AbortController();
    pending = controller;
    const { signal } = controller;
    const deadline = setTimeout(/* 给下一轮请求留出时间。 */ () => controller.abort(), 2900);
    try {
      const response = await fetch("/api/market/quotes", { signal, cache: "no-store" });
      if (signal.aborted) return;
      if (response.status === 401) return unauthorized();
      const quotes = response.ok ? await response.json() : {};
      if (!signal.aborted) apply(quotes);
    } catch {
      if (!stopped) apply({});
    } finally {
      clearTimeout(deadline);
      pending = undefined;
    }
  }
  void refresh();
  const timer = setInterval(refresh, intervalMs);
  return /* 停止轮询并忽略迟到的响应。 */ () => {
    clearInterval(timer);
    stopped = true;
    pending?.abort();
  };
}
