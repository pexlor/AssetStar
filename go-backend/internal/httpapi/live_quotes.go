package httpapi

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"time"

	"assetstar-go/internal/service"
)

// liveQuote 表示行情源本次返回的单价、计价币种和报价日期。
type liveQuote struct {
	Price    float64 `json:"price"`
	Currency string  `json:"currency"`
	Date     string  `json:"date"`
}

// liveQuotes 只查询当前用户持有的证券，绕过历史行情缓存，不改写账本。
func (a *app) liveQuotes(w http.ResponseWriter, r *http.Request) {
	u := a.need(w, r)
	if u == nil {
		return
	}
	if r.Method != http.MethodGet {
		fail(w, 405, "方法不允许")
		return
	}
	assets, err := a.listAssets(u.ID)
	if err != nil {
		fail(w, 500, "读取持仓失败")
		return
	}
	symbols := make(map[string]bool)
	for _, item := range assets {
		if (item.Category == "stock" || item.Category == "fund") && item.Code != nil && item.Quantity != nil && *item.Quantity > 0 {
			symbols[item.Category+":"+strings.ToUpper(strings.TrimSpace(*item.Code))] = true
		}
	}
	fetch := a.quote
	if fetch == nil {
		fetch = fetchLiveQuote
	}
	// 在下一轮刷新前返回成功的报价，避免慢源阻塞其他证券。
	ctx, cancel := context.WithTimeout(r.Context(), 2500*time.Millisecond)
	defer cancel()
	client := contextClient(ctx, &http.Client{})
	results := make(map[string]liveQuote)
	var mu sync.Mutex
	var wg sync.WaitGroup
	slots := make(chan struct{}, 8)
	for key := range symbols {
		slots <- struct{}{}
		if ctx.Err() != nil {
			break
		}
		wg.Add(1)
		// 限制同时访问外部行情源的数量，并按证券合并成功结果。
		go func() {
			defer wg.Done()
			category, code, _ := strings.Cut(key, ":")
			price, currency, date, err := fetch(client, category, code)
			if err == nil && finitePositive(price) && service.Currency(currency) {
				mu.Lock()
				results[key] = liveQuote{price, currency, date}
				mu.Unlock()
			}
			<-slots
		}()
	}
	wg.Wait()
	w.Header().Set("Cache-Control", "no-store")
	out(w, 200, results)
}
