// 预测引擎测试：验证逐项收益、现金流、联合波动、通胀与流动资产口径。
package service

import (
	"encoding/json"
	"math"
	"reflect"
	"strings"
	"testing"
)

// TestForecastSnapshotEmptyPortfolioKeepsArrays 验证空持仓预测响应仍返回空数组，避免前端拿到 null 崩溃。
func TestForecastSnapshotEmptyPortfolioKeepsArrays(t *testing.T) {
	out := ForecastFromSnapshot(ForecastInput{AsOf: day("2026-01-01"), Rates: map[string]float64{"CNY": 1}}, Retirement{Complete: true}, nil, ForecastOptions{Years: 1, Paths: 1})
	raw, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	for _, fragment := range []string{`"assets":[]`, `"series":[`, `"benchmarks":{}`} {
		if !strings.Contains(string(raw), fragment) {
			t.Fatalf("missing %s in %s", fragment, raw)
		}
	}
}

// TestForecastCompoundsAssetsSeparately 验证五年逐项复利不会被加权平均复利替代。
func TestForecastCompoundsAssetsSeparately(t *testing.T) {
	in := ForecastInput{AsOf: day("2026-01-01"), Rates: map[string]float64{"CNY": 1}, Assets: []ForecastHolding{{ID: 1, Category: "deposit", Currency: "CNY", Amount: 50000000, AnnualRate: 20}, {ID: 2, Category: "deposit", Currency: "CNY", Amount: 50000000}}}
	out, err := SimulateForecast(in, ForecastOptions{Years: 5, Paths: 20})
	if err != nil {
		t.Fatal(err)
	}
	end := out.Series[5]
	if math.Abs(float64(end.P50)-174416000) > 1 {
		t.Fatalf("%+v", end)
	}
}

// TestForecastDatedPrincipalInflationAndLiquidity 验证现金不计息、日期边界、通胀及固定资产纳入退休目标。
func TestForecastDatedPrincipalInflationAndLiquidity(t *testing.T) {
	in := ForecastInput{AsOf: day("2026-01-01"), Rates: map[string]float64{"CNY": 1}, Target: 1200000, Assets: []ForecastHolding{{ID: 1, Category: "fixed", Currency: "CNY", Amount: 1000000, AnnualRate: 50}}, MonthlySavings: 10000, Events: []Cashflow{{Date: "2026-01-01", Amount: 999000, Currency: "CNY"}, {Date: "2026-02-15", Amount: 100000, Currency: "CNY"}, {Date: "2027-01-02", Amount: 999000, Currency: "CNY"}}}
	out, err := SimulateForecast(in, ForecastOptions{Years: 1, Inflation: 10, Paths: 10})
	if err != nil {
		t.Fatal(err)
	}
	p := out.Series[1]
	if p.P50 != 1220000 || p.LiquidP50 != 1220000 || p.Contributions != 220000 || p.Probability != 0 || out.RetirementDate != "" {
		t.Fatalf("%+v", out)
	}
	if out.ThisMonth.Contributions != 10000 || out.ThisMonth.InvestmentGain != 0 {
		t.Fatalf("month %+v", out.ThisMonth)
	}
	if p.RealP50 >= p.P50 || p.Target <= 1200000 {
		t.Fatal("inflation ignored")
	}
}

// monthlyFixture 构造十年末日价格，交替上涨下跌用于检验联合抽样。
func monthlyFixture(rate float64) []PriceObservation {
	out := []PriceObservation{}
	price := 100.0
	for i := 0; i <= 120; i++ {
		date := day("2015-01-01").AddDate(0, i+1, -1)
		if i > 0 {
			v := rate
			if i%2 == 0 {
				v = -rate
			}
			price *= math.Exp(v)
		}
		out = append(out, PriceObservation{Date: date.Format("2006-01-02"), Price: price, TotalPrice: price})
	}
	return out
}

// TestForecastJointPathsAndReproducibility 验证同收益资产比例保持固定，随机结果可复现。
func TestForecastJointPathsAndReproducibility(t *testing.T) {
	h := monthlyFixture(.05)
	in := ForecastInput{AsOf: day("2025-02-01"), Rates: map[string]float64{"CNY": 1}, History: map[string][]PriceObservation{"cn_equity": h, "own": h}, Assets: []ForecastHolding{{ID: 1, Category: "stock", Currency: "CNY", Amount: 100000, Class: "cn_equity", Key: "own"}, {ID: 2, Category: "stock", Currency: "CNY", Amount: 200000, Class: "cn_equity", Key: "own"}}}
	a, err := SimulateForecast(in, ForecastOptions{Years: 1, Paths: 100})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := SimulateForecast(in, ForecastOptions{Years: 1, Paths: 100})
	if !reflect.DeepEqual(a, b) {
		t.Fatal("nonrepeatable forecast")
	}
	if a.Series[1].P10 >= a.Series[1].P90 {
		t.Fatal("volatility lost")
	}
	if math.Abs(float64(a.Assets[1].Forecast)/float64(a.Assets[0].Forecast)-2) > .0001 {
		t.Fatal("independent asset draws")
	}
	in.History["cn_equity"] = h[:10]
	if _, err = SimulateForecast(in, ForecastOptions{Years: 1, Paths: 100}); err == nil {
		t.Fatal("short benchmark accepted")
	}
}

// TestForecastForeignPrincipalNeedsRates 验证区间内外币到账缺失汇率不可默认为零。
func TestForecastForeignPrincipalNeedsRates(t *testing.T) {
	in := ForecastInput{AsOf: day("2026-01-01"), Rates: map[string]float64{"CNY": 1}, Events: []Cashflow{{Date: "2026-04-01", Amount: 10000, Currency: "USD"}}}
	if _, err := SimulateForecast(in, ForecastOptions{Years: 1, Paths: 10}); err == nil {
		t.Fatal("missing FX accepted")
	}
	in.Events[0].Date = "2028-01-01"
	if _, err := SimulateForecast(in, ForecastOptions{Years: 1, Paths: 10}); err != nil {
		t.Fatal(err)
	}
}

// TestForecastHorizonDoesNotChangeEarlierYears 验证切换预测期限不会改变相同年份的模拟结果。
func TestForecastHorizonDoesNotChangeEarlierYears(t *testing.T) {
	h := monthlyFixture(.05)
	in := ForecastInput{AsOf: day("2025-02-01"), Rates: map[string]float64{"CNY": 1}, History: map[string][]PriceObservation{"cn_equity": h, "own": h}, Assets: []ForecastHolding{{ID: 1, Category: "stock", Currency: "CNY", Amount: 100000, Class: "cn_equity", Key: "own"}}}
	one, err := SimulateForecast(in, ForecastOptions{Years: 1, Paths: 100})
	if err != nil {
		t.Fatal(err)
	}
	three, err := SimulateForecast(in, ForecastOptions{Years: 3, Paths: 100})
	if err != nil {
		t.Fatal(err)
	}
	if one.Series[1] != three.Series[1] {
		t.Fatalf("horizon changed year1: %+v %+v", one.Series[1], three.Series[1])
	}
}

// TestForecastBlockCentering 验证端点异常在实际三月抽样权重下不引入外汇或证券残差漂移。
func TestForecastBlockCentering(t *testing.T) {
	rows := monthlyFixture(0)
	rows[len(rows)-1].TotalPrice *= math.Exp(.3)
	in := ForecastInput{AsOf: day("2025-02-01"), Rates: map[string]float64{"USD": 7, "CNY": 1}, FX: map[string][]PriceObservation{"USD": rows}, History: map[string][]PriceObservation{"own": rows, "us_equity": rows}, Assets: []ForecastHolding{{ID: 1, Category: "stock", Currency: "USD", Amount: 100, Key: "own", Class: "us_equity"}}}
	m, err := prepareForecastModel(in, ForecastOptions{Years: 1})
	if err != nil {
		t.Fatal(err)
	}
	for _, series := range [][]float64{m.FX["USD"], m.Residual[0]} {
		sum := 0.0
		for _, start := range m.Starts {
			for j := 0; j < 3; j++ {
				sum += series[start+j]
			}
		}
		if math.Abs(sum/float64(len(m.Starts)*3)) > 1e-12 {
			t.Fatalf("block drift %g", sum)
		}
	}
}

// TestForecastRequiresContinuousCommonHistory 验证累计月份足够但最长共同区间不足三年的输入被拒绝。
func TestForecastRequiresContinuousCommonHistory(t *testing.T) {
	rows := monthlyFixture(0)
	sparse := []PriceObservation{}
	for i, p := range rows {
		if (i >= 1 && i <= 13) || (i >= 30 && i <= 42) || (i >= 60 && i <= 72) {
			sparse = append(sparse, p)
		}
	}
	in := ForecastInput{AsOf: day("2025-02-01"), Rates: map[string]float64{"USD": 7, "CNY": 1}, FX: map[string][]PriceObservation{"USD": sparse}, Assets: []ForecastHolding{{ID: 1, Category: "deposit", Currency: "USD", Amount: 100}}}
	if _, err := SimulateForecast(in, ForecastOptions{Years: 1, Paths: 1}); err == nil {
		t.Fatal("disconnected sample accepted")
	}
}

// TestForecastRetirementIncludesEveryAsset 验证旧排除参数也不能遗漏公积金、固定资产和普通资产，达标计算与总额一致。
func TestForecastRetirementIncludesEveryAsset(t *testing.T) {
	in := ForecastInput{AsOf: day("2026-01-01"), Rates: map[string]float64{"CNY": 1}, Target: 600000, Assets: []ForecastHolding{{ID: 1, Category: "deposit", Currency: "CNY", Amount: 100000}, {ID: 2, Category: "housing", Currency: "CNY", Amount: 200000}, {ID: 3, Category: "fixed", Currency: "CNY", Amount: 300000, AnnualRate: 50}}}
	out, err := SimulateForecast(in, ForecastOptions{Years: 1, Paths: 5, IncludeRestricted: false})
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range out.Series {
		if p.P50 != 600000 || p.LiquidP50 != p.P50 || p.Probability != 1 {
			t.Fatalf("excluded asset: %+v", p)
		}
	}
	if out.RetirementDate != "2026-01-01" {
		t.Fatalf("date %s", out.RetirementDate)
	}
}

// TestForecastLiabilitiesReduceNetWorthWithoutReturns 验证负债只按固定金额扣减净资产、不产生收益且同步影响退休进度。
func TestForecastLiabilitiesReduceNetWorthWithoutReturns(t *testing.T) {
	in := ForecastInput{AsOf: day("2026-01-01"), Rates: map[string]float64{"CNY": 1}, Target: 100000,
		Assets:      []ForecastHolding{{ID: 1, Category: "deposit", Currency: "CNY", Amount: 100000, AnnualRate: 10}},
		Liabilities: []ForecastHolding{{ID: 2, Category: "liability", Currency: "CNY", Amount: 20000, AnnualRate: 50}},
	}
	out, err := SimulateForecast(in, ForecastOptions{Years: 1, Paths: 1})
	if err != nil {
		t.Fatal(err)
	}
	if len(out.Assets) != 1 || out.Series[0].P50 != 80000 || math.Abs(float64(out.Series[1].P50)-90000) > 1 {
		t.Fatalf("liability forecast %+v", out.Series)
	}
	response := ForecastFromSnapshot(in, Retirement{Complete: true, TargetCNY: 100000}, nil, ForecastOptions{Years: 1, Paths: 1})
	if response.Retirement.LiquidCNY != 80000 || response.Retirement.Progress != 80 {
		t.Fatalf("liability retirement %+v", response.Retirement)
	}
}

// TestForecastLiabilityRequiresValidNetWorthAndFX 验证净资产为负或外币负债缺少汇率历史时明确拒绝预测。
func TestForecastLiabilityRequiresValidNetWorthAndFX(t *testing.T) {
	in := ForecastInput{AsOf: day("2026-01-01"), Rates: map[string]float64{"CNY": 1},
		Assets:      []ForecastHolding{{ID: 1, Category: "deposit", Currency: "CNY", Amount: 10000}},
		Liabilities: []ForecastHolding{{ID: 2, Category: "liability", Currency: "CNY", Amount: 20000}},
	}
	if _, err := SimulateForecast(in, ForecastOptions{Years: 1, Paths: 1}); err == nil || !strings.Contains(err.Error(), "净资产为负") {
		t.Fatalf("negative net worth accepted: %v", err)
	}
	foreign := ForecastInput{AsOf: day("2026-01-01"), Rates: map[string]float64{"CNY": 1, "USD": 7},
		Assets:      []ForecastHolding{{ID: 1, Category: "deposit", Currency: "CNY", Amount: 100000}},
		Liabilities: []ForecastHolding{{ID: 2, Category: "liability", Currency: "USD", Amount: 100}},
	}
	if _, err := SimulateForecast(foreign, ForecastOptions{Years: 1, Paths: 1}); err == nil || !strings.Contains(err.Error(), "历史汇率") {
		t.Fatalf("missing liability FX history accepted: %v", err)
	}
}
