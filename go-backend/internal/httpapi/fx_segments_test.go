package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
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
