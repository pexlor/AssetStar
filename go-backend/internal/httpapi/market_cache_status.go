package httpapi

import (
	"database/sql"
	"net/http"
	"sort"
	"strings"

	"assetstar-go/internal/service"
)

// Cache status is scoped to the caller's holdings; job records contain no
// account identities or balances. It is useful for CLI and deployment checks.
// marketCacheStatus 返回当前用户持仓的涨跌幅基准、缓存覆盖情况、日快照数和当天任务状态。
func (a *app) marketCacheStatus(w http.ResponseWriter, r *http.Request) {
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
		fail(w, 500, err.Error())
		return
	}
	securities := []map[string]any{}
	seen := map[string]bool{}
	for _, asset := range assets {
		if asset.Code == nil {
			continue
		}
		cat, code, e := marketIdentity(asset.Category, *asset.Code)
		if e != nil {
			continue
		}
		key := cat + ":" + code
		if seen[key] {
			continue
		}
		seen[key] = true
		var count int
		var first, last, checked, failure, retry string
		if e = a.db.QueryRow(`SELECT COUNT(*),COALESCE(MIN(price_date),''),COALESCE(MAX(price_date),'') FROM market_daily_prices WHERE category=? AND code=?`, cat, code).Scan(&count, &first, &last); e != nil {
			fail(w, 500, e.Error())
			return
		}
		a.db.QueryRow(`SELECT checked_at,last_error,retry_after FROM market_sync_state WHERE category=? AND code=?`, cat, code).Scan(&checked, &failure, &retry)
		var quoteDate, quoteSource, historySource, fetchedAt, currency string
		var price float64
		e = a.db.QueryRow("SELECT price,currency,price_date,source,fetched_at FROM market_quotes WHERE category=? AND code=?", cat, code).Scan(&price, &currency, &quoteDate, &quoteSource, &fetchedAt)
		if e != nil && e != sql.ErrNoRows {
			writeAPIError(w, e)
			return
		}
		var latest, previous priceReference
		e = a.db.QueryRow("SELECT source,price_date,price,currency FROM market_daily_prices WHERE category=? AND code=? ORDER BY price_date DESC LIMIT 1", cat, code).Scan(&historySource, &latest.Date, &latest.Price, &latest.Currency)
		if e != nil && e != sql.ErrNoRows {
			writeAPIError(w, e)
			return
		}
		e = a.db.QueryRow(`SELECT price_date,price,currency FROM market_daily_prices
			WHERE category=? AND code=? AND price_date<? ORDER BY price_date DESC LIMIT 1`, cat, code, quoteDate).Scan(&previous.Date, &previous.Price, &previous.Currency)
		if e != nil && e != sql.ErrNoRows {
			writeAPIError(w, e)
			return
		}
		var returns int
		a.db.QueryRow(`SELECT COUNT(*) FROM market_returns WHERE category=? AND code=? AND calculation_date=?`, cat, code, marketDate()).Scan(&returns)
		securities = append(securities, map[string]any{
			"name": asset.Name, "category": asset.Category, "code": strings.ToUpper(*asset.Code),
			"references": []priceReference{latest, previous},
			"quote":      price, "currency": currency, "quoteDate": quoteDate, "quoteSource": quoteSource,
			"historySource": historySource, "chartable": cat == "stock", "dailyRows": count, "firstDate": first, "lastDate": last,
			"checkedAt": checked, "fetchedAt": fetchedAt, "error": failure, "retryAfter": retry,
			"returnIntervals": returns, "pending": marketCacheFor(a.db).busy(cat, code),
		})
	}
	jobs := []map[string]any{}
	rows, err := a.db.Query(`SELECT slot,job_state,started_at,finished_at,success_count,failure_count,last_error FROM market_refresh_runs WHERE run_date=? ORDER BY slot`, marketDate())
	if err != nil {
		fail(w, 500, err.Error())
		return
	}
	for rows.Next() {
		var slot, state, start, end, message string
		var good, bad int
		if err = rows.Scan(&slot, &state, &start, &end, &good, &bad, &message); err != nil {
			rows.Close()
			fail(w, 500, err.Error())
			return
		}
		jobs = append(jobs, map[string]any{"slot": slot, "state": state, "startedAt": start, "finishedAt": end, "successCount": good, "failureCount": bad, "error": message})
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		fail(w, 500, err.Error())
		return
	}
	var snapshots int
	a.db.QueryRow(`SELECT COUNT(*) FROM asset_daily_snapshots WHERE user_id=? AND snapshot_date=?`, u.ID, marketDate()).Scan(&snapshots)
	fx, err := a.marketFXStatus(assets)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	out(w, 200, map[string]any{"fx": fx, "date": marketDate(), "timezone": "Asia/Shanghai", "securities": securities, "scheduledRuns": jobs, "assetSnapshots": snapshots})
}

// priceReference 提供实时或缓存报价可用的历史原币价格及比较日期。
type priceReference struct {
	Date     string  `json:"date"`
	Price    float64 `json:"price"`
	Currency string  `json:"currency"`
}

// marketFXStatus 仅列出本人资产币种所依赖的汇率、上期汇率及已完成的年度回补片段。
func (a *app) marketFXStatus(assets []service.Asset) ([]map[string]any, error) {
	currencies := map[string]bool{}
	for _, asset := range assets {
		if asset.Currency != "CNY" {
			currencies[asset.Currency] = true
		}
	}
	names := []string{}
	for currency := range currencies {
		names = append(names, currency)
	}
	sort.Strings(names)
	result := []map[string]any{}
	for _, currency := range names {
		var rate float64
		var date, from, to, checked, failure string
		err := a.db.QueryRow("SELECT cny_rate,rate_date FROM exchange_rates WHERE currency=?", currency).Scan(&rate, &date)
		if err != nil && err != sql.ErrNoRows {
			return nil, err
		}
		err = a.db.QueryRow("SELECT covered_from,covered_to,checked_at,last_error FROM market_sync_state WHERE category='fx' AND code=?", currency).Scan(&from, &to, &checked, &failure)
		if err != nil && err != sql.ErrNoRows {
			return nil, err
		}
		previous := priceReference{Currency: "CNY"}
		err = a.db.QueryRow(`SELECT rate_date,cny_rate FROM exchange_rate_history
			WHERE currency=? AND rate_date<? ORDER BY rate_date DESC LIMIT 1`, currency, date).Scan(&previous.Date, &previous.Price)
		if err != nil && err != sql.ErrNoRows {
			return nil, err
		}
		var segments, days int
		err = a.db.QueryRow("SELECT COUNT(*) FROM market_sync_state WHERE category='fx_segment' AND code LIKE ?", currency+":%").Scan(&segments)
		if err != nil {
			return nil, err
		}
		err = a.db.QueryRow("SELECT COUNT(*) FROM exchange_rate_history WHERE currency=?", currency).Scan(&days)
		if err != nil {
			return nil, err
		}
		result = append(result, map[string]any{"references": []priceReference{previous}, "currency": currency, "rate": rate, "date": date, "from": from, "to": to, "checkedAt": checked, "error": failure, "segments": segments, "days": days})
	}
	return result, nil
}

// fxPoint 表示交易日每一单位外币对应的人民币金额。
type fxPoint struct {
	Date string  `json:"date"`
	Rate float64 `json:"rate"`
}

// fxHistory 仅在展开当前用户资产涉及的外币时读取本地历史，避免随报价轮询重复发送。
func (a *app) fxHistory(w http.ResponseWriter, r *http.Request) {
	u := a.need(w, r)
	if u == nil {
		return
	}
	if r.Method != http.MethodGet {
		fail(w, 405, "方法不允许")
		return
	}
	currency := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("currency")))
	if currency == "CNY" || !service.Currency(currency) {
		fail(w, 400, "请选择外币")
		return
	}
	assets, err := a.listAssets(u.ID)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	found := false
	for _, asset := range assets {
		if asset.Currency == currency {
			found = true
			break
		}
	}
	if !found {
		fail(w, 404, "未找到该币种")
		return
	}
	rows, err := a.db.QueryContext(r.Context(), `SELECT rate_date,cny_rate FROM exchange_rate_history WHERE currency=? AND cny_rate>0 ORDER BY rate_date`, currency)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	defer rows.Close()
	points := []fxPoint{}
	for rows.Next() {
		var p fxPoint
		if err = rows.Scan(&p.Date, &p.Rate); err != nil {
			writeAPIError(w, err)
			return
		}
		points = append(points, p)
	}
	if err = rows.Err(); err != nil {
		writeAPIError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	out(w, 200, map[string]any{"points": points})
}
