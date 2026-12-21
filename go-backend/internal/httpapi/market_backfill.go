package httpapi

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"time"
)

const missingBar = "(open_price IS NULL OR high_price IS NULL OR low_price IS NULL OR volume IS NULL)"

// BackfillDailyBars 按证券回填已有日线，网络请求期间不占用数据库连接。
func BackfillDailyBars(ctx context.Context, db *sql.DB, client *http.Client) error {
	rows, err := db.QueryContext(ctx, `SELECT category,code,min(price_date),max(price_date) FROM market_daily_prices WHERE category IN ('stock','fund') AND `+missingBar+` GROUP BY category,code`)
	if err != nil {
		return err
	}
	defer rows.Close()
	var gaps []barGap
	for rows.Next() {
		var g barGap
		if err = rows.Scan(&g.cat, &g.code, &g.start, &g.end); err != nil {
			return err
		}
		if g.cat == "stock" || isExchangeFund(g.code) || isUSSecurity(g.code) {
			gaps = append(gaps, g)
		}
	}
	if err = rows.Err(); err != nil {
		return err
	}
	var failures []error
	for _, g := range gaps {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err := backfillSecurity(ctx, db, client, g); err != nil {
			failures = append(failures, fmt.Errorf("%s: %w", g.code, err))
		}
	}
	return errors.Join(failures...)
}

// barGap 记录单只证券尚未补齐的交易日区间。
type barGap struct{ cat, code, start, end string }

// backfillSecurity 分年读取腾讯原始日线或批量读取 Yahoo 行情，最后核对缺失数量。
func backfillSecurity(ctx context.Context, db *sql.DB, client *http.Client, g barGap) error {
	from, e := time.Parse(time.DateOnly, g.start)
	if e != nil {
		return e
	}
	to, e := time.Parse(time.DateOnly, g.end)
	if e != nil {
		return e
	}
	symbol, currency, e := tencentSymbol(g.cat, g.code)
	if isUSSecurity(g.code) || currency == "HKD" {
		series, e := fetchUSSeries(ctx, client, g.code, from.AddDate(0, 0, -10))
		if e != nil {
			return e
		}
		if e = fillDailyBars(ctx, db, g.cat, g.code, series.Rows); e != nil {
			return e
		}
	} else {
		if e != nil {
			return e
		}
		for !from.After(to) {
			stop := time.Date(from.Year(), 12, 31, 0, 0, 0, 0, time.UTC)
			if stop.After(to) {
				stop = to
			}
			points, e := fetchTencentRange(ctx, client, symbol, from, stop, "")
			if e != nil {
				return fmt.Errorf("%s: %w", from.Format(time.DateOnly), e)
			}
			var bars []dailyObservation
			for _, p := range points {
				bars = append(bars, dailyObservation{Date: p.at.Format(time.DateOnly), Price: p.price, dailyBar: p.dailyBar})
			}
			if e = fillDailyBars(ctx, db, g.cat, g.code, bars); e != nil {
				return e
			}
			from = stop.AddDate(0, 0, 1)
		}
	}
	var n int
	if err := db.QueryRowContext(ctx, "SELECT count(*) FROM market_daily_prices WHERE category=? AND code=? AND "+missingBar, g.cat, g.code).Scan(&n); err != nil {
		return err
	}
	if n > 0 {
		return fmt.Errorf("仍有 %d 条日线缺失或收盘价不匹配", n)
	}
	return nil
}

// fillDailyBars 仅补同日同收盘价的空字段，避免混合不同复权口径或覆盖原始数据。
func fillDailyBars(ctx context.Context, db *sql.DB, cat, code string, bars []dailyObservation) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	stmt, err := tx.PrepareContext(ctx, `UPDATE market_daily_prices SET open_price=COALESCE(open_price,?),high_price=COALESCE(high_price,?),low_price=COALESCE(low_price,?),volume=COALESCE(volume,?)
 WHERE category=? AND code=? AND price_date=? AND price=? AND `+missingBar)
	if err != nil {
		return err
	}
	defer stmt.Close()
	for _, b := range bars {
		if _, err = stmt.ExecContext(ctx, b.Open, b.High, b.Low, b.Volume, cat, code, b.Date, b.Price); err != nil {
			return err
		}
	}
	return tx.Commit()
}
