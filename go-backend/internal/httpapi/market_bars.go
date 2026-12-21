package httpapi

import "net/http"

// chartBar 保存交易日的原始价格、复权收盘价与可空成交量。
type chartBar struct {
	Date     string   `json:"date"`
	Open     float64  `json:"open"`
	High     float64  `json:"high"`
	Low      float64  `json:"low"`
	Close    float64  `json:"close"`
	Adjusted float64  `json:"adjusted"`
	Volume   *float64 `json:"volume"`
}

// marketBars 仅返回当前用户持仓对应的本地日线，不在查看图表时请求上游。
func (a *app) marketBars(w http.ResponseWriter, r *http.Request) {
	u := a.need(w, r)
	if u == nil {
		return
	}
	if r.Method != http.MethodGet {
		fail(w, 405, "方法不允许")
		return
	}
	q := r.URL.Query()
	cat, code, err := marketIdentity(q.Get("category"), q.Get("code"))
	if err != nil || cat != "stock" {
		fail(w, 400, "不支持该证券")
		return
	}
	assets, err := a.listAssets(u.ID)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	owned := false
	for _, asset := range assets {
		if asset.Code == nil {
			continue
		}
		c, k, e := marketIdentity(asset.Category, *asset.Code)
		if e == nil && c == cat && k == code {
			owned = true
			break
		}
	}
	if !owned {
		fail(w, 404, "未找到持仓")
		return
	}
	rows, err := a.db.QueryContext(r.Context(), `SELECT price_date,open_price,high_price,low_price,price,return_price,volume,currency FROM market_daily_prices
 WHERE category=? AND code=? AND low_price>0 AND low_price<=min(open_price,price) AND high_price>=max(open_price,price) AND return_price>0 ORDER BY price_date`, cat, code)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	defer rows.Close()
	bars := []chartBar{}
	var currency string
	for rows.Next() {
		var b chartBar
		if err = rows.Scan(&b.Date, &b.Open, &b.High, &b.Low, &b.Close, &b.Adjusted, &b.Volume, &currency); err != nil {
			writeAPIError(w, err)
			return
		}
		bars = append(bars, b)
	}
	if err = rows.Err(); err != nil {
		writeAPIError(w, err)
		return
	}
	unit := "股"
	if currency == "CNY" {
		unit = "手"
	}
	w.Header().Set("Cache-Control", "private, no-store")
	out(w, 200, map[string]any{"bars": bars, "unit": unit, "currency": currency})
}
