package httpapi

import (
	"context"
	"fmt"
	"math"
	"time"
)

// saveRecentQuote 独立发布报价，避免日线请求失败或旧收盘价覆盖新报价。
func (c *marketCache) saveRecentQuote(ctx context.Context, cat, code string, price float64, currency, date, source string) error {
	if _, err := time.Parse(time.DateOnly, date); err != nil || !finitePositive(price) || !serviceCurrency(currency) {
		return fmt.Errorf("最新报价无效")
	}
	_, err := c.db.ExecContext(ctx, `INSERT INTO market_quotes(category,code,price,currency,price_date,source,fetched_at)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(category,code) DO UPDATE SET
        price=excluded.price,currency=excluded.currency,price_date=excluded.price_date,
        source=excluded.source,fetched_at=excluded.fetched_at
        WHERE excluded.price_date>=market_quotes.price_date`, cat, code, price, currency, date, source, cacheTime())
	return err
}

// syncRecent 优先发布最新报价，仅插入近 30 天缺失的日线，不触发历史重建或汇率回补。
func (c *marketCache) syncRecent(ctx context.Context, cat, code string) error {
	var liveDate string
	if cat != "money" {
		price, currency, date, err := fetchLiveQuote(contextClient(ctx, c.client), cat, code)
		if err == nil {
			source := "腾讯财经报价"
			if cat == "fund" {
				source = "东方财富基金净值"
			}
			if err = c.saveRecentQuote(ctx, cat, code, price, currency, date, source); err != nil {
				return err
			}
			liveDate = date
		}
	}
	today := marketDate()
	end, _ := time.Parse(time.DateOnly, today)
	from := end.AddDate(0, 0, -29)
	series, err := fetchMarketHistory(ctx, c.client, cat, code, from)
	if err != nil {
		return fmt.Errorf("近期日线补齐失败：%w", err)
	}
	// 货币基金使用收益序列，其他证券只在日线更新或实时报价不可用时回退。
	if series.QuoteDate > liveDate && series.QuoteDate <= today {
		if err = c.saveRecentQuote(ctx, cat, code, series.Quote, series.Currency, series.QuoteDate, series.Source); err != nil {
			return err
		}
	}
	tx, err := c.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	now := cacheTime()
	var added int64
	for _, row := range series.Rows {
		// 基金分页可能跨越窗口下界，不能将整页历史写入缓存。
		if row.Date < from.Format(time.DateOnly) || row.Date > today {
			continue
		}
		if _, err = time.Parse(time.DateOnly, row.Date); err != nil || !finitePositive(row.Price) || !finitePositive(row.ReturnPrice) || math.IsNaN(row.Income) || math.IsInf(row.Income, 0) {
			return fmt.Errorf("每日行情无效")
		}
		result, err := tx.ExecContext(ctx, `INSERT INTO market_daily_prices(category,code,price_date,price,return_price,income,annual_rate,currency,source,fetched_at)
            VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(category,code,price_date) DO NOTHING`, cat, code, row.Date, row.Price, row.ReturnPrice, row.Income, row.AnnualRate, series.Currency, series.Source, now)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		if err != nil {
			return err
		}
		added += n
	}
	// 仅在新增日线时标记收益输入变化，完整覆盖范围和全量检查时间由常规任务维护。
	_, err = tx.ExecContext(ctx, `INSERT INTO market_sync_state(category,code,checked_at,last_success,observation_count,input_version)
        VALUES(?,?,?,?,?,?) ON CONFLICT(category,code) DO UPDATE SET
        checked_at=excluded.checked_at,last_success=excluded.last_success,last_error='',retry_after='',
        observation_count=MAX(observation_count,(SELECT COUNT(*) FROM market_daily_prices WHERE category=? AND code=?)),
        input_version=input_version+excluded.input_version`, cat, code, now, now, added, added > 0, cat, code)
	if err != nil {
		return err
	}
	return tx.Commit()
}
