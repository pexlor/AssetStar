package httpapi

import (
	"context"
	"net/http"
	"testing"
	"time"
)

// TestMarketCenterDates 验证报价和历史日期各自保留，并且用户不能看到其他持仓。
func TestMarketCenterDates(t *testing.T) {
	db, h, c := apiFixture(t)
	_, err := db.Exec(`INSERT INTO assets(user_id,name,category,code,quantity,amount,currency) VALUES(1,'港股','stock','02800.HK',1,100,'HKD'),(2,'private','stock','SECRET',1,100,'USD');
 INSERT INTO market_quotes VALUES('stock','02800.HK',22.4,'HKD','2026-12-11','腾讯报价','now');
 INSERT INTO market_daily_prices(category,code,price_date,price,return_price,currency,source,fetched_at) VALUES('stock','02800.HK','2026-12-10',22.62,22.62,'HKD','Yahoo','now');`)
	if err != nil {
		t.Fatal(err)
	}
	s, b := requestAPI(t, h, c, "", "GET", "/api/market/cache-status", "", "")
	if s != 200 {
		t.Fatal(s, b)
	}
	rows := b["securities"].([]any)
	if len(rows) != 1 {
		t.Fatal(rows)
	}
	v := rows[0].(map[string]any)
	if v["quoteDate"] != "2026-12-11" || v["lastDate"] != "2026-12-10" || v["quoteSource"] != "腾讯报价" || v["historySource"] != "Yahoo" {
		t.Fatal(v)
	}
}

// TestMarketQuoteSourcePersists 验证报价来源和历史来源分别写入，收益缓存仍使用历史口径。
func TestMarketQuoteSourcePersists(t *testing.T) {
	db, _, _ := apiFixture(t)
	cache := marketCacheFor(db)
	cache.fetch = func(context.Context, *http.Client, string, string, time.Time) (marketSeries, error) {
		return marketSeries{Rows: []dailyObservation{{Date: "2015-01-01", Price: 1, ReturnPrice: 1}, {Date: marketDate(), Price: 2, ReturnPrice: 2}}, Currency: "CNY", Source: "历史供应商", QuoteSource: "报价供应商", Quote: 2.1, QuoteDate: marketDate()}, nil
	}
	<-cache.startSync("stock", "SH510300", false)
	var quoteSource, historySource string
	if err := db.QueryRow("SELECT source FROM market_quotes WHERE code='SH510300'").Scan(&quoteSource); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow("SELECT source FROM market_daily_prices WHERE code='SH510300' LIMIT 1").Scan(&historySource); err != nil {
		t.Fatal(err)
	}
	if quoteSource != "报价供应商" || historySource != "历史供应商" {
		t.Fatal(quoteSource, historySource)
	}
}

// TestMarketBars 校验用户隔离、缺失行情过滤及交易日排序。
func TestMarketBars(t *testing.T) {
	db, h, c := apiFixture(t)
	_, err := db.Exec(`INSERT INTO assets(user_id,name,category,code,quantity,amount,currency) VALUES(1,'ETF','fund','510300',1,100,'CNY'),(2,'私有','stock','QQQ',1,100,'USD');
 INSERT INTO market_daily_prices(category,code,price_date,price,return_price,currency,source,fetched_at,open_price,high_price,low_price,volume) VALUES
 ('stock','SH510300','2026-12-11',3,2,'CNY','test','now',2,4,1,NULL),
 ('stock','SH510300','2026-12-09',3,2,'CNY','test','now',NULL,NULL,NULL,NULL),
 ('stock','SH510300','2026-12-10',3,2,'CNY','test','now',2,4,1,0);`)
	if err != nil {
		t.Fatal(err)
	}
	s, b := requestAPI(t, h, c, "", "GET", "/api/market/bars?category=fund&code=510300", "", "")
	if s != 200 || b["unit"] != "手" {
		t.Fatal(s, b)
	}
	bars := b["bars"].([]any)
	if len(bars) != 2 || bars[0].(map[string]any)["date"] != "2026-12-10" || bars[1].(map[string]any)["volume"] != nil {
		t.Fatal(bars)
	}
	s, _ = requestAPI(t, h, c, "", "GET", "/api/market/bars?category=stock&code=QQQ", "", "")
	if s != 404 {
		t.Fatal(s)
	}
}

// TestFXHistory 校验汇率方向、日期顺序、空历史和用户币种隔离。
func TestFXHistory(t *testing.T) {
	db, h, c := apiFixture(t)
	_, err := db.Exec(`INSERT INTO assets(user_id,name,category,amount,currency) VALUES(1,'美元','cash',100,'USD'),(1,'日元','cash',100,'JPY'),(2,'欧元','cash',100,'EUR');
 DELETE FROM exchange_rate_history;
 INSERT INTO exchange_rate_history(currency,cny_rate,rate_date,source,fetched_at) VALUES('USD',7.2,'2026-01-02','test','now'),('USD',7.1,'2026-01-01','test','now'),('EUR',8,'2026-01-01','test','now')`)
	if err != nil {
		t.Fatal(err)
	}
	const path = "/api/market/fx-history?currency="
	s, b := requestAPI(t, h, c, "", "GET", path+"usd", "", "")
	if s != 200 {
		t.Fatal(s, b)
	}
	p := b["points"].([]any)
	if len(p) != 2 || p[0].(map[string]any)["rate"] != 7.1 || p[1].(map[string]any)["date"] != "2026-01-02" {
		t.Fatal(p)
	}
	for code, want := range map[string]int{"JPY": 200, "EUR": 404, "CNY": 400, "": 400} {
		s, b = requestAPI(t, h, c, "", "GET", path+code, "", "")
		if s != want || s == 200 && len(b["points"].([]any)) != 0 {
			t.Fatal(code, s, b)
		}
	}
}

// TestMarketReferences 确认同日数据不会作为上期基准，实时跨日时仍可读取最近收盘价。
func TestMarketReferences(t *testing.T) {
	db, h, c := apiFixture(t)
	_, err := db.Exec(`INSERT INTO assets(user_id,name,category,code,quantity,amount,currency) VALUES(1,'股票','stock','QQQ',1,100,'USD');
	INSERT INTO market_quotes VALUES('stock','QQQ',110,'USD','2026-12-14','test','now');
	INSERT INTO market_daily_prices(category,code,price_date,price,return_price,currency,source,fetched_at) VALUES
	('stock','QQQ','2026-12-11',100,90,'USD','test','now'),('stock','QQQ','2026-12-14',110,99,'USD','test','now');
	INSERT OR REPLACE INTO exchange_rates(currency,cny_rate,rate_date) VALUES('USD',7.2,'2026-12-14');
	INSERT OR REPLACE INTO exchange_rate_history(currency,cny_rate,rate_date,source,fetched_at) VALUES('USD',7.1,'2026-12-11','test','now'),('USD',7.2,'2026-12-14','test','now')`)
	if err != nil {
		t.Fatal(err)
	}
	status, body := requestAPI(t, h, c, "", "GET", "/api/market/cache-status", "", "")
	if status != 200 {
		t.Fatal(status, body)
	}
	for key, want := range map[string][]float64{"securities": {110, 100}, "fx": {7.1}} {
		refs := body[key].([]any)[0].(map[string]any)["references"].([]any)
		for i, price := range want {
			if refs[i].(map[string]any)["price"] != price {
				t.Fatal(key, refs)
			}
		}
	}
}
