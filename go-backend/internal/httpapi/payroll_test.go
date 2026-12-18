package httpapi

import (
	"fmt"
	"strings"
	"testing"
)

// TestPayHistoryAndReceipts 验证跨年工资、年度奖金覆盖、幂等入账、冻结和撤销。
func TestPayHistoryAndReceipts(t *testing.T) {
	db, h, c := apiFixture(t)
	_, err := db.Exec(`INSERT INTO income_settings(user_id,monthly_salary,annual_bonus,compensation) VALUES(1,1000000,3000000,'{"bonusSettings":{"workStartDate":"2020-01-01","payMonth":2,"payDay":28,"yearOffset":1}}');
 INSERT INTO assets(user_id,name,category,amount,currency) VALUES(1,'工资卡','deposit',10000,'CNY'),(2,'他人','deposit',100,'CNY'),(1,'美元','deposit',100,'USD');
 INSERT INTO accounts(user_id,name,kind) VALUES(1,'银行','bank');
 INSERT INTO asset_account_links(user_id,asset_id,account_id) VALUES(1,1,1)`)
	if err != nil {
		t.Fatal(err)
	}
	// call 发起经过登录鉴权的测试请求。
	call := func(method, path, body, key string, want int) map[string]any {
		t.Helper()
		status, v := requestAPI(t, h, c, "", method, path, body, key)
		if status != want {
			t.Fatalf("%s %d %v", path, status, v)
		}
		return v
	}
	// balance 检查余额只在确认或撤销后发生一次变化。
	balance := func(want int) {
		t.Helper()
		var amount int
		if err := db.QueryRow("SELECT amount FROM assets WHERE id=1").Scan(&amount); err != nil || amount != want {
			t.Fatal(amount, err)
		}
	}
	plan := `{"version":1,"rates":[{"month":"2023-05","salary":1500000}],"bonuses":[{"year":2022,"mode":"none"},{"year":2023,"mode":"months","months":2.5,"parts":[{"date":"2024-01-15","share":3333},{"date":"2024-03-01","share":6667}]}]}`
	call("PATCH", "/api/income", strings.Replace(plan, "6667", "6666", 1), "bad-plan", 400)
	call("PATCH", "/api/income", plan, "new-plan", 200)
	const cal = "/api/salary-calendar?month="
	v := call("GET", cal+"2023-04", "", "", 200)
	if v["month_payout"].(map[string]any)["base"] != float64(1000000) || len(v["slips"].([]any)) != 12 {
		t.Fatal("旧月薪或不发奖年度错误")
	}
	v = call("GET", cal+"2024-02", "", "", 200)
	var sum float64
	for _, raw := range v["slips"].([]any) {
		s := raw.(map[string]any)
		if s["kind"] == "bonus" {
			sum += s["amount"].(float64)
		}
	}
	if sum != 3375000 || len(v["events"].([]any)) != 0 {
		t.Fatal("年终奖分期重复或遗漏", sum)
	}
	const endpoint = "/api/income/receipts"
	payload := `{"version":2,"key":"salary:2023-05","month":"2023-05","expected":1500000,"actual":1200012,"received":"2023-06-15","credit":true,"asset":{"id":1,"version":1,"link_id":1,"observation_id":0}}`
	call("POST", endpoint, strings.Replace(payload, `"id":1`, `"id":2`, 1), "wrong-user", 404)
	call("POST", endpoint, strings.Replace(payload, `"link_id":1`, `"link_id":0`, 1), "stale-link", 409)
	call("POST", endpoint, strings.NewReplacer(`"id":1`, `"id":3`, `"link_id":1`, `"link_id":0`).Replace(payload), "wrong-ccy", 400)
	call("POST", endpoint+"?dryRun=true", payload, "", 200)
	balance(10000)
	saved := call("POST", endpoint, payload, "receipt", 200)
	call("POST", endpoint, payload, "receipt", 200)
	call("POST", endpoint, payload, "duplicate", 409)
	balance(1210012)
	call("PATCH", "/api/income", `{"version":2,"rates":[{"month":"2023-05","salary":1800000}]}`, "raise", 200)
	v = call("GET", cal+"2023-05", "", "", 200)
	rec := v["receipts"].(map[string]any)["salary:2023-05"].(map[string]any)
	if rec["slip"].(map[string]any)["amount"] != float64(1500000) || rec["account_id"] != float64(1) {
		t.Fatal("已确认工资单未锁定")
	}
	call("POST", fmt.Sprintf("/api/asset-changes/%.0f/undo", saved["id"]), "{}", "undo", 200)
	balance(10000)
	call("POST", endpoint, `{"version":3,"key":"salary:2023-05","month":"2023-05","expected":1800000,"actual":1234500,"received":"2023-06-15"}`, "only-confirm", 200)
	balance(10000)
	call("POST", endpoint, `{"version":3,"month":"2024-01","key":"bonus:2023:1","expected":1349865,"actual":1300000,"received":"2024-01-15","asset":{"id":3,"version":1,"link_id":0,"observation_id":0}}`, "bonus-foreign", 400)
	call("POST", endpoint, `{"version":3,"month":"2024-01","key":"bonus:2023:1","expected":1349865,"actual":1300000,"received":"2024-01-15"}`, "bonus-first", 200)
	call("PATCH", "/api/income", `{"version":3,"bonuses":[]}`, "locked-bonus", 409)
}
