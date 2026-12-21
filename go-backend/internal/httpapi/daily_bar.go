package httpapi

import "math"

// dailyBar 保存与原始收盘价同口径的行情，腾讯成交量为手，Yahoo 为股。
type dailyBar struct {
	Open, High, Low, Volume *float64
}

// setPrices 仅接收上下界同时覆盖开盘价和收盘价的有效价格。
func (b *dailyBar) setPrices(o, h, l, c float64) {
	if finitePositive(o) && finitePositive(h) && finitePositive(l) && l <= math.Min(o, c) && h >= math.Max(o, c) {
		b.Open, b.High, b.Low = &o, &h, &l
	}
}

// setVolume 保留零成交量，忽略无效数值。
func (b *dailyBar) setVolume(v float64) {
	if v >= 0 && !math.IsInf(v, 0) {
		b.Volume = &v
	}
}

const insertDailyPrice = `INSERT INTO market_daily_prices(category,code,price_date,price,return_price,income,annual_rate,currency,source,fetched_at,open_price,high_price,low_price,volume)
VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(category,code,price_date) DO NOTHING`
