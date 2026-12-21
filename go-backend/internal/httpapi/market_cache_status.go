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
// marketCacheStatus 返回当前用户持仓的缓存覆盖情况、日快照数和当天任务状态。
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
		e = a.db.QueryRow("SELECT source FROM market_daily_prices WHERE category=? AND code=? ORDER BY price_date DESC LIMIT 1", cat, code).Scan(&historySource)
		if e != nil && e != sql.ErrNoRows {
			writeAPIError(w, e)
			return
		}
		var returns int
		a.db.QueryRow(`SELECT COUNT(*) FROM market_returns WHERE category=? AND code=? AND calculation_date=?`, cat, code, marketDate()).Scan(&returns)
		securities = append(securities, map[string]any{
			"name": asset.Name, "category": asset.Category, "code": strings.ToUpper(*asset.Code),
			"quote": price, "currency": currency, "quoteDate": quoteDate, "quoteSource": quoteSource,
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

// marketFXStatus 仅列出本人资产币种所依赖的汇率及已完成的年度回补片段。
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
		var segments, days int
		err = a.db.QueryRow("SELECT COUNT(*) FROM market_sync_state WHERE category='fx_segment' AND code LIKE ?", currency+":%").Scan(&segments)
		if err != nil {
			return nil, err
		}
		err = a.db.QueryRow("SELECT COUNT(*) FROM exchange_rate_history WHERE currency=?", currency).Scan(&days)
		if err != nil {
			return nil, err
		}
		result = append(result, map[string]any{"currency": currency, "rate": rate, "date": date, "from": from, "to": to, "checkedAt": checked, "error": failure, "segments": segments, "days": days})
	}
	return result, nil
}
