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
	// 实收替换预计，修改后仅增减差额，重复使用旧版本应失败。
	lookup := func(key string) map[string]any {
		t.Helper()
		data := call("GET", cal+"2024-02", "", "", 200)
		for _, row := range data["lifetime"].([]any) {
			x := row.(map[string]any)
			if x["key"] == key {
				return x
			}
		}
		return nil
	}
	if x := lookup("salary:2023-05"); x["cny"] != float64(1200012) || x["status"] != "paid" {
		t.Fatal(x)
	}
	if x := lookup("bonus:2023:1"); x["cny"] != float64(1124888) {
		t.Fatal(x)
	}

	call("PATCH", "/api/income", `{"version":2,"rates":[{"month":"2023-05","salary":1800000}]}`, "raise", 200)
	v = call("GET", cal+"2023-05", "", "", 200)
	rec := v["receipts"].(map[string]any)["salary:2023-05"].(map[string]any)
	if rec["slip"].(map[string]any)["amount"] != float64(1500000) || rec["account_id"] != float64(1) {
		t.Fatal("已确认工资单未锁定")
	}
	call("POST", fmt.Sprintf("/api/asset-changes/%.0f/undo", saved["id"]), "{}", "undo", 200)
	balance(10000)
	if x := lookup("salary:2023-05"); x["cny"] != float64(1800000) || x["status"] != "pending" {
		t.Fatal(x)
	}
	call("POST", endpoint, `{"version":3,"key":"salary:2023-05","month":"2023-05","expected":1800000,"actual":1234500,"received":"2023-06-15"}`, "only-confirm", 200)
	balance(10000)
	call("POST", endpoint, `{"version":3,"month":"2024-01","key":"bonus:2023:1","expected":1349865,"actual":1300000,"received":"2024-01-15","asset":{"id":3,"version":1,"link_id":0,"observation_id":0}}`, "bonus-foreign", 400)
	call("POST", endpoint, `{"version":3,"month":"2024-01","key":"bonus:2023:1","expected":1349865,"actual":1300000,"received":"2024-01-15"}`, "bonus-first", 200)
	call("PATCH", "/api/income", `{"version":3,"bonuses":[]}`, "locked-bonus", 409)
	call("PATCH", "/api/income", `{"version":3,"bonusYear":{"year":2023,"enabled":false}}`, "locked-bonus", 409)
	unpaid := call("POST", endpoint, `{"version":3,"month":"2024-03","key":"bonus:2023:2","expected":2700135,"unpaid":true}`, "unpaid", 200)
	if lookup("bonus:2023:2") != nil {
		t.Fatal("未发放奖金被计入")
	}
	call("POST", endpoint, fmt.Sprintf(`{"version":3,"revision":%.0f,"month":"2024-03","key":"bonus:2023:2","expected":2700135,"received":"2024-03-01","actual":2000000}`, unpaid["id"]), "late", 200)
	if x := lookup("bonus:2023:2"); x["cny"] != float64(2000000) {
		t.Fatal(x)
	}
	// 读取当前存款版本，模拟用户在旧工资入账后重新打开更正弹窗。
	correction := func(rev float64, actual int) string {
		book := call("GET", "/api/accounts", "", "", 200)
		for _, item := range book["assets"].([]any) {
			a := item.(map[string]any)
			if a["id"] == float64(1) {
				return fmt.Sprintf(`{"version":3,"revision":%.0f,"month":"2023-06","key":"salary:2023-06","expected":1800000,"actual":%d,"received":"2023-07-15","credit":true,"asset":{"id":1,"version":%.0f,"link_id":1,"observation_id":%.0f}}`, rev, actual, a["version"], a["observation"].(map[string]any)["id"])
			}
		}
		t.Fatal("无存款")
		return ""
	}
	first := call("POST", endpoint, correction(0, 1700000), "june", 200)
	revised := call("POST", endpoint, correction(first["id"].(float64), 1650000), "fix", 200)
	balance(1660000)
	call("POST", endpoint, correction(first["id"].(float64), 1750000), "stale", 409)
	if x := lookup("salary:2023-06"); x["cny"] != float64(1650000) {
		t.Fatal(x)
	}
	call("POST", fmt.Sprintf("/api/asset-changes/%.0f/undo", revised["id"]), "{}", "undo-edit", 200)
	balance(1710000)
	if x := lookup("salary:2023-06"); x["cny"] != float64(1700000) {
		t.Fatal(x)
	}
}

// TestLifetimeFX 只对已变现或到期的期权按对应日期折算，到账汇率保存后不随行情变化。
func TestLifetimeFX(t *testing.T) {
	db, h, c := apiFixture(t)
	_, err := db.Exec(`INSERT INTO salary_settings(user_id,settings) VALUES(1,'{"start_date":"2024-01-15"}');
 INSERT INTO income_settings(user_id,monthly_salary,compensation) VALUES(1,1000000,'{"options":[{"name":"期权","currency":"USD","quantity":4,"marketPrice":100,"batches":[{"id":"a","quantity":1,"vestDate":"2024-02-01","cashMode":"immediate"},{"id":"b","quantity":1,"vestDate":"2024-04-01","cashMode":"hold"},{"id":"c","quantity":1,"vestDate":"2024-05-01","cashMode":"date","cashDate":"2099-01-01"},{"id":"d","quantity":1,"vestDate":"2024-06-01","cashMode":"immediate"}]}]}');
 INSERT INTO exchange_rate_history(currency,cny_rate,rate_date,source,fetched_at) VALUES('USD',7,'2024-02-01','test','now'),('USD',7.5,'2024-02-02','test','now')`)
	if err != nil {
		t.Fatal(err)
	}
	// verify 核对跨年度查询只出现一次，缺失汇率不会当成人民币。
	verify := func(want float64) {
		t.Helper()
		status, v := requestAPI(t, h, c, "", "GET", "/api/salary-calendar?month=2025-01", "", "")
		if status != 200 {
			t.Fatal(status, v)
		}
		count := 0
		for _, x := range v["lifetime"].([]any) {
			row := x.(map[string]any)
			if row["kind"] != "option" {
				continue
			}
			count++
			if row["key"] == "option:a" && row["cny"] != want || row["key"] == "option:d" && row["cny"] != nil {
				t.Fatal(row)
			}
		}
		if count != 2 {
			t.Fatal(count)
		}
	}
	verify(70000)
	status, v := requestAPI(t, h, c, "", "POST", "/api/income/receipts", `{"version":1,"key":"option:a","month":"2024-02","received":"2024-02-02","actual":9000,"expected":10000}`, "fx")
	if status != 200 {
		t.Fatal(status, v)
	}
	if _, err = db.Exec("UPDATE exchange_rate_history SET cny_rate=9"); err != nil {
		t.Fatal(err)
	}
	verify(67500)
}
