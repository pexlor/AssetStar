package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"
)

// TestFXSegmentsResume 验证跨年分段，失败保留成功年份，重试跳过已完成段且错误可清除。
func TestFXSegmentsResume(t *testing.T) {
	db, _, _ := apiFixture(t)
	cache := marketCacheFor(db)
	calls := map[string]int{}
	failing := true
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		from, to := r.URL.Query().Get("from"), r.URL.Query().Get("to")
		calls[from]++
		if from == "2025-01-01" && failing {
			http.Error(w, "later", 503)
			return
		}
		if from[:4] != to[:4] {
			t.Error("跨年请求", from, to)
		}
		json.NewEncoder(w).Encode([]frankfurterRate{{Date: from, Base: "HKD", Quote: "CNY", Rate: 0.9}, {Date: to, Base: "HKD", Quote: "CNY", Rate: 0.91}})
	}))
	defer server.Close()
	cache.client = &http.Client{Transport: rewriteTransport{server.URL}}
	if err := cache.ensureFX(context.Background(), "HKD", "2024-06-01", "2025-06-01", false); err == nil {
		t.Fatal("应报告失败")
	}
	var n int
	if err := db.QueryRow("SELECT COUNT(*) FROM exchange_rate_history").Scan(&n); err != nil || n != 2 {
		t.Fatal(n, err)
	}
	failing = false
	if err := cache.ensureFX(context.Background(), "HKD", "2024-06-01", "2025-06-01", false); err != nil {
		t.Fatal(err)
	}
	if calls["2024-06-01"] != 1 || calls["2025-01-01"] != 2 {
		t.Fatal(calls)
	}
	if err := cache.ensureFX(context.Background(), "HKD", "2024-01-01", "2025-12-01", false); err != nil {
		t.Fatal(err)
	}
	var first, last, failure string
	db.QueryRow("SELECT covered_from,covered_to,last_error FROM market_sync_state WHERE category='fx' AND code='HKD'").Scan(&first, &last, &failure)
	if first != "2024-01-01" || last != "2025-12-01" || failure != "" {
		t.Fatal(first, last, failure)
	}
}

// rewriteTransport 将公开接口请求发送到本机测试服务。
type rewriteTransport struct{ base string }

// RoundTrip 保留参数，使测试覆盖正式解析与持久化逻辑。
func (r rewriteTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	target, err := http.NewRequestWithContext(req.Context(), req.Method, r.base+"?"+req.URL.RawQuery, nil)
	if err != nil {
		return nil, err
	}
	return http.DefaultTransport.RoundTrip(target)
}

// TestFXIncrementalCoverage 验证扩展两端只补缺口及七天重叠，过期或强刷不重下历史年份。
func TestFXIncrementalCoverage(t *testing.T) {
	db, _, _ := apiFixture(t)
	c := marketCacheFor(db)
	var calls []string
	c.client.Transport = localQuoteTransport(func(r *http.Request) (*http.Response, error) {
		q := r.URL.Query()
		calls = append(calls, q.Get("from")+"/"+q.Get("to"))
		body, _ := json.Marshal([]frankfurterRate{{Date: q.Get("from"), Base: "USD", Quote: "CNY", Rate: 7}})
		return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(body))}, nil
	})
	ctx := context.Background()
	if err := c.ensureUSDFX(ctx, "2023-01-10", "2023-12-30", false); err != nil {
		t.Fatal(err)
	}
	if err := c.ensureUSDFX(ctx, "2023-01-01", "2023-12-31", false); err != nil {
		t.Fatal(err)
	}
	for _, force := range []bool{false, true} {
		if _, err := db.Exec("UPDATE market_sync_state SET checked_at='2023-12-31T00:00:00Z' WHERE category IN ('fx','fx_segment')"); err != nil {
			t.Fatal(err)
		}
		if err := c.ensureUSDFX(ctx, "2023-01-01", "2023-12-31", force); err != nil {
			t.Fatal(err)
		}
	}
	want := []string{"2023-01-10/2023-12-30", "2023-01-01/2023-01-16", "2023-12-24/2023-12-31"}
	if !slices.Equal(calls, want) {
		t.Fatal(calls)
	}
}

// TestFXTimeoutCachedRates 验证超时后仅允许有效的缓存汇率参与年化计算。
func TestFXTimeoutCachedRates(t *testing.T) {
	db, _, _ := apiFixture(t)
	c := marketCacheFor(db)
	c.client.Transport = localQuoteTransport(func(*http.Request) (*http.Response, error) { return nil, context.DeadlineExceeded })
	today := time.Now().UTC()
	first, last := today.AddDate(-2, 0, 0).Format(time.DateOnly), today.Format(time.DateOnly)
	c.fetch = func(context.Context, *http.Client, string, string, time.Time) (marketSeries, error) {
		return marketSeries{Rows: []dailyObservation{{Date: first, Price: 1, ReturnPrice: 1}, {Date: last, Price: 2, ReturnPrice: 2}}, Currency: "USD", Source: "test", Quote: 2, QuoteDate: last, InceptionKnown: true}, nil
	}
	ctx := context.Background()
	if err := c.sync(ctx, "stock", "TEST", false); !errors.Is(err, errFXTimeout) {
		t.Fatal(err)
	}
	for _, date := range []string{first, last} {
		if _, err := db.Exec("INSERT INTO exchange_rate_history(currency,cny_rate,rate_date,source,fetched_at) VALUES('USD',7,?,'test','now')", date); err != nil {
			t.Fatal(err)
		}
	}
	if err := c.sync(ctx, "stock", "TEST", false); err != nil {
		t.Fatal(err)
	}
}

// TestFXForceRecent 验证强刷仅复查近期七天，跨年时按年度拆分。
func TestFXForceRecent(t *testing.T) {
	db, _, _ := apiFixture(t)
	c := marketCacheFor(db)
	now := time.Now().In(shanghai)
	left, right := now.AddDate(-1, 0, 0).Format(time.DateOnly), now.Format(time.DateOnly)
	recent := now.AddDate(0, 0, -6).Format(time.DateOnly)
	var starts []string
	c.client.Transport = localQuoteTransport(func(r *http.Request) (*http.Response, error) {
		q := r.URL.Query()
		starts = append(starts, q.Get("from"))
		body, _ := json.Marshal([]frankfurterRate{{Date: q.Get("from"), Base: "USD", Quote: "CNY", Rate: 7}})
		return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(body))}, nil
	})
	ctx := context.Background()
	if err := c.ensureUSDFX(ctx, left, right, false); err != nil {
		t.Fatal(err)
	}
	starts = nil
	if _, err := db.Exec("UPDATE market_sync_state SET checked_at='2023-12-31T00:00:00Z' WHERE category IN ('fx','fx_segment')"); err != nil {
		t.Fatal(err)
	}
	if err := c.ensureUSDFX(ctx, left, right, true); err != nil {
		t.Fatal(err)
	}
	want := []string{recent}
	if recent[:4] != right[:4] {
		want = append(want, right[:4]+"-01-01")
	}
	if !slices.Equal(starts, want) {
		t.Fatal(starts)
	}
}
