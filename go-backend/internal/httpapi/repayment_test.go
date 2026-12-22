package httpapi

import (
	"fmt"
	"testing"
)

// TestRepaymentLifecycle 验证双边还款、预览、幂等、逾期日及撤销。
func TestRepaymentLifecycle(t *testing.T) {
	db, h, c := apiFixture(t)
	// post 发起操作并检查响应状态。
	post := func(path, body, key string, want int) map[string]any {
		t.Helper()
		status, data := requestAPI(t, h, c, "", "POST", path, body, key)
		if status != want {
			t.Fatalf("%s: %d %v", path, status, data)
		}
		return data
	}
	const assets = "/api/assets"
	const repay = "/api/repayments"
	post(assets, `{"category":"deposit","name":"存款","amount":101,"due_date":"2028-02-29"}`, "deposit", 201)
	post(assets, `{"category":"liability","name":"账单","amount":100,"debt_rate":3.7,"due_date":"2027-01-01"}`, "debt", 201)
	post(assets, `{"category":"deposit","name":"日期错误","amount":101,"due_date":"2027-02-29"}`, "bad-date", 400)
	post(assets, `{"category":"deposit","name":"借款利率错误","amount":101,"debt_rate":1}`, "bad-rate", 400)
	const body = `{"id":2,"version":1,"deposit_id":1,"deposit_version":1,"principal":4000,"interest":100,"next_date":"2027-02-01"}`
	preview := post(repay+"?dryRun=true", body, "", 200)
	if preview["impact"].(map[string]any)["delta"] != float64(-100) {
		t.Fatal(preview)
	}
	post(repay, `{"id":2,"version":1,"deposit_id":1,"deposit_version":1,"principal":10000,"interest":101}`, "over", 400)
	post(repay, `{"id":2,"version":1,"principal":10001}`, "overpaid", 400)
	post(repay, `{"id":2,"version":1,"principal":100,"deposit_id":1,"deposit_version":2}`, "stale", 409)
	post(repay, body, "partial", 200)
	post(repay, body, "partial", 200)
	post(repay, body, "stale-debt", 409)
	// check 检查两边账本余额和下次还款日。
	check := func(count int) {
		t.Helper()
		var n int
		if err := db.QueryRow(`SELECT COUNT(*) FROM assets WHERE archived_at IS NULL AND amount=6000 AND ((id=1 AND due_date='2028-02-29') OR (id=2 AND debt_rate=3.7 AND due_date='2027-02-01'))`).Scan(&n); err != nil || n != count {
			t.Fatal(n, err)
		}
	}
	check(2)
	full := post(repay, `{"id":2,"version":2,"deposit_id":1,"deposit_version":2,"principal":6000}`, "full", 200)
	check(0)
	post(fmt.Sprintf("/api/asset-changes/%.0f/undo", full["id"]), "{}", "undo", 200)
	check(2)
	status, out := requestAPI(t, h, c, "", "PATCH", assets, `{"id":1,"version":4,"due_date":"","annualRate":0.1}`, "renew")
	if status != 200 || out["after"].(map[string]any)["due_date"] != "" {
		t.Fatal(status, out)
	}
}
