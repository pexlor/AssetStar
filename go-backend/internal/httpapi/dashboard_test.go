package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"assetstar-go/internal/service"
)

// 验证每轮都重新取价、相同代码只查一次，失败项不影响其他持仓和原账本。
func TestLiveQuotes(t *testing.T) {
	db, _, cookie := apiFixture(t)
	_, err := db.Exec(`INSERT INTO assets(user_id,name,category,code,amount,quantity,currency) VALUES
	(1,'A','stock','AAPL',20000,2,'USD'),(1,'B','stock','AAPL',10000,1,'USD'),
	(1,'C','fund','123456',500,1,'CNY')`)
	if err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	// 模拟股票价格逐次上涨和基金暂无有效报价。
	a := &app{db: db, quote: func(_ *http.Client, category, code string) (float64, string, string, error) {
		if category == "fund" {
			return 0, "CNY", "", nil
		}
		return 100 + float64(calls.Add(1)), "USD", "2026-10-04", nil
	}}
	handler := a.routes()
	for _, want := range []float64{101, 102} {
		r := httptest.NewRequest("GET", "/api/market/quotes", nil)
		r.AddCookie(cookie)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		var quotes map[string]liveQuote
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &quotes) != nil || len(quotes) != 1 || quotes["stock:AAPL"].Price != want {
			t.Fatalf("报价不符合预期: %d %s", w.Code, w.Body.String())
		}
	}
	items, err := a.listAssets(1)
	if err != nil || len(items) != 3 || items[0].Amount != 20000 {
		t.Fatalf("账本发生变化: %v %v", items, err)
	}
}

// 首页必须直接显示本地持仓；即使外部行情一直没有响应也不能阻塞打开账本。
func TestDashboardReturnsStoredAssetsWithoutWaitingForQuotes(t *testing.T) {
	db, _, cookie := apiFixture(t)
	if _, err := db.Exec(`INSERT INTO assets(user_id,name,category,code,amount,quantity,currency) VALUES(1,'Apple','stock','AAPL',20000,2,'USD')`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO exchange_rates(currency,cny_rate,rate_date) VALUES('USD',7,'2026-10-04')`); err != nil {
		t.Fatal(err)
	}
	release := make(chan struct{})
	done := make(chan struct{})
	a := &app{db: db, ledger: service.NewLedger(db), quote: func(_ *http.Client, _, _ string) (float64, string, string, error) {
		<-release
		return 150, "USD", "2026-10-04", nil
	}}
	r := httptest.NewRequest("GET", "/api/dashboard", nil)
	r.AddCookie(cookie)
	w := httptest.NewRecorder()
	defer func() { close(release); <-done }()
	go func() { a.routes().ServeHTTP(w, r); close(done) }()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("首页等待外部行情，无法返回本地账本")
	}
	var v struct {
		Assets []service.Asset `json:"assets"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
		t.Fatal(err)
	}
	if w.Code != 200 || len(v.Assets) != 1 || v.Assets[0].Amount != 20000 {
		t.Fatalf("首页未返回原始本地持仓: status=%d body=%s", w.Code, w.Body.String())
	}
	var amount, history int
	if err := db.QueryRow(`SELECT amount FROM assets WHERE user_id=1`).Scan(&amount); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT COUNT(*) FROM asset_history WHERE user_id=1`).Scan(&history); err != nil {
		t.Fatal(err)
	}
	if amount != 20000 || history != 0 {
		t.Fatalf("打开首页意外改写本地持仓或历史: amount=%d history=%d", amount, history)
	}
}
