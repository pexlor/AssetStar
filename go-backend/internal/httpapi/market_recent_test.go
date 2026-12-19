package httpapi

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

// TestRecentMarketRefresh 验证持仓按钮只补近 30 个自然日的缺口，并保留旧记录和历史覆盖状态。
func TestRecentMarketRefresh(t *testing.T) {
	db, h, cookie := apiFixture(t)
	cache := marketCacheFor(db)
	cache.retryDelays = nil
	today, _ := time.Parse(time.DateOnly, marketDate())
	// date 返回相对今天的日期，便于验证窗口边界。
	date := func(n int) string { return today.AddDate(0, 0, n).Format(time.DateOnly) }
	_, err := db.Exec(`INSERT INTO assets(user_id,name,category,code,quantity,amount,currency) VALUES(1,'基金','fund','021000',1,100,'CNY');
    INSERT INTO market_daily_prices(category,code,price_date,price,return_price,currency,source,fetched_at) VALUES('fund','021000',?,1,1,'CNY','旧记录','old');
    INSERT INTO market_sync_state(category,code,covered_from,full_checked_at,observation_count,input_version) VALUES('fund','021000','2020-01-01','old',1,3)`, date(-1))
	if err != nil {
		t.Fatal(err)
	}
	started := make(chan struct{}, 2)
	resume := make(chan struct{})
	calls := 0
	// 模拟基金报价先于历史接口返回，历史分页跨越 30 天边界。
	cache.client.Transport = localQuoteTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		body := fmt.Sprintf(`{"Data":{"LSJZList":[{"FSRQ":"%s","DWJZ":"3"}]}}`, date(0))
		if r.URL.Query().Get("pageSize") != "1" {
			started <- struct{}{}
			<-resume
			body = fmt.Sprintf(`{"TotalCount":500,"PageSize":3,"Data":{"LSJZList":[{"FSRQ":"%s","DWJZ":"2"},{"FSRQ":"%s","DWJZ":"2"},{"FSRQ":"%s","DWJZ":"2"}]}}`, date(-1), date(-29), date(-30))
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	for i := 0; i < 2; i++ {
		status, _ := requestAPI(t, h, cookie, "", "GET", "/api/market?refresh=recent", "", "")
		if status != 200 {
			t.Fatal(status)
		}
		if i == 0 {
			select {
			case <-started:
			case <-time.After(3 * time.Second):
				t.Fatal("未触发日线同步")
			}
		}
	}
	cache.mu.Lock()
	done := cache.flights["recent:fund:021000"]
	cache.mu.Unlock()
	var price float64
	err = db.QueryRow("SELECT price FROM market_quotes WHERE code='021000'").Scan(&price)
	close(resume)
	if err != nil || price != 3 || done == nil {
		t.Fatal(price, err)
	}
	<-done
	if calls != 2 {
		t.Fatal(calls)
	}
	var count, version int
	var first, covered, full string
	if err = db.QueryRow("SELECT COUNT(*),MIN(price_date),SUM(price) FROM market_daily_prices WHERE code='021000'").Scan(&count, &first, &price); err != nil || count != 2 || first != date(-29) || price != 3 {
		t.Fatal(count, first, price, err)
	}
	if err = db.QueryRow("SELECT covered_from,full_checked_at,input_version,observation_count FROM market_sync_state WHERE code='021000'").Scan(&covered, &full, &version, &count); err != nil || covered != "2020-01-01" || full != "old" || version != 4 || count != 2 {
		t.Fatal(covered, full, version, count, err)
	}
}

// TestRecentQuoteSurvivesFailure 验证无历史缓存时，补齐失败不会撤销报价或允许更旧日期回退。
func TestRecentQuoteSurvivesFailure(t *testing.T) {
	db, _, _ := apiFixture(t)
	cache := marketCacheFor(db)
	// 仅最新报价可用，历史接口返回服务错误。
	cache.client.Transport = localQuoteTransport(func(r *http.Request) (*http.Response, error) {
		status := 200
		if r.URL.Query().Get("pageSize") != "1" {
			status = 503
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(`{"Data":{"LSJZList":[{"FSRQ":"2026-01-02","DWJZ":"3"}]}}`))}, nil
	})
	ctx := context.Background()
	if err := cache.syncRecent(ctx, "fund", "021000"); err == nil {
		t.Fatal("未报告历史错误")
	}
	if err := cache.saveRecentQuote(ctx, "fund", "021000", 2, "CNY", "2026-01-01", "旧日线"); err != nil {
		t.Fatal(err)
	}
	var price float64
	if err := db.QueryRow("SELECT price FROM market_quotes WHERE code='021000'").Scan(&price); err != nil || price != 3 {
		t.Fatal(price, err)
	}
}
