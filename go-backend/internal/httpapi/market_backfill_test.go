package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

// TestBackfillDailyBars 验证收盘价不符时跳过、补齐后不再请求及原有收益价格不变。
func TestBackfillDailyBars(t *testing.T) {
	db, _, _ := apiFixture(t)
	_, err := db.Exec(`INSERT INTO market_daily_prices(category,code,price_date,price,return_price,currency,source,fetched_at) VALUES('stock','SH600519','2026-01-05',20,9,'CNY','test','old')`)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"code":0,"data":{"sh600519":{"day":[["2026-01-05","18","19","21","17","123"]]}}}`)
	}))
	defer server.Close()
	client := &http.Client{Transport: quoteTransportForCache{server.URL}}
	ctx := context.Background()
	if BackfillDailyBars(ctx, db, client) == nil {
		t.Fatal("未识别收盘价冲突")
	}
	if _, err = db.Exec("UPDATE market_daily_prices SET price=19 WHERE open_price IS NULL"); err != nil {
		t.Fatal(err)
	}
	if err = BackfillDailyBars(ctx, db, client); err != nil {
		t.Fatal(err)
	}
	server.Close()
	if err = BackfillDailyBars(ctx, db, client); err != nil {
		t.Fatal(err)
	}
	var n int
	if err = db.QueryRow(`SELECT count(*) FROM market_daily_prices WHERE open_price=18 AND high_price=21 AND low_price=17 AND price=19 AND volume=123 AND return_price=9 AND fetched_at='old'`).Scan(&n); err != nil || n != 1 {
		t.Fatal(n, err)
	}
}
