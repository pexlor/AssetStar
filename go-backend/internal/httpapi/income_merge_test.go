package httpapi

import (
	"strings"
	"testing"
)

// TestIncomeMerge 验证旧账本只读、逐项确认、跨入口一致、版本保护及原记录保留。
func TestIncomeMerge(t *testing.T) {
	db, h, c := apiFixture(t)
	// read 获取指定用户的计薪设置。
	read := func() map[string]any {
		status, v := requestAPI(t, h, c, "", "GET", "/api/salary-calendar?month=2026-12", "", "")
		if status != 200 {
			t.Fatal(status, v)
		}
		return v["settings"].(map[string]any)
	}
	if read()["monthly_salary"] != float64(0) {
		t.Fatal("新用户不应显示示例月薪")
	}
	_, err := db.Exec(`INSERT INTO income_settings(user_id,monthly_salary,monthly_savings,annual_bonus,compensation) VALUES(1,2000000,500000,1000000,'{"bonusSettings":{"workStartDate":"2024-01-01","payMonth":2,"payDay":28,"yearOffset":1}}')`)
	if err != nil {
		t.Fatal(err)
	}
	if read()["start_date"] != "2024-01-01" {
		t.Fatal("未继承入职日")
	}
	_, err = db.Exec(`INSERT INTO salary_settings(user_id,settings) VALUES(1,'{"monthly_salary":1500000,"start_date":"2025-01-01"}')`)
	if err != nil {
		t.Fatal(err)
	}
	s := read()
	if s["income_salary"] != float64(2000000) || s["bonus_start"] != "2024-01-01" || s["version"] != float64(1) {
		t.Fatal(s)
	}
	payload := salarySettingsPayload(1, 15000, 15)
	status, _ := requestAPI(t, h, c, "", "PUT", "/api/salary-calendar/settings", payload, "blocked")
	if status != 409 {
		t.Fatal("未确认时不能覆盖", status)
	}
	confirmed := strings.Replace(payload, "{", `{"incomeVersion":1,"resolveSalary":true,"resolveDate":true,"keepBonusDate":true,`, 1)
	status, v := requestAPI(t, h, c, "", "PUT", "/api/salary-calendar/settings", confirmed, "confirmed")
	if status != 200 {
		t.Fatal(status, v)
	}
	s = read()
	if s["income_salary"] != nil || s["bonus_start"] != nil || s["start_date"] != "2025-01-01" {
		t.Fatal(s)
	}
	_, v = requestAPI(t, h, c, "", "GET", "/api/income", "", "")
	i := v["income"].(map[string]any)
	if i["monthly_salary"] != float64(1500000) || i["monthly_savings"] != float64(500000) || i["bonus_settings"].(map[string]any)["workStartDate"] != "2024-01-01" {
		t.Fatal("旧数据被覆盖")
	}
	status, _ = requestAPI(t, h, c, "", "PATCH", "/api/income", `{"version":2,"monthlySalary":20123.45}`, "modify")
	if status != 200 || read()["monthly_salary"] != float64(2012345) {
		t.Fatal("修改月薪后计薪不一致", status)
	}
}

// TestSeparateBonusDate 验证原来只填过奖金入职日的用户切换独立起算日时仍保有原始入职日。
func TestSeparateBonusDate(t *testing.T) {
	db, h, c := apiFixture(t)
	_, err := db.Exec(`INSERT INTO income_settings(user_id,monthly_salary,annual_bonus,compensation) VALUES(1,1500000,1000000,'{"bonusSettings":{"workStartDate":"2024-01-01","payMonth":2,"payDay":28,"yearOffset":1}}')`)
	if err != nil {
		t.Fatal(err)
	}
	status, _ := requestAPI(t, h, c, "", "PATCH", "/api/income", `{"version":1,"bonusSettings":{"customStart":true,"workStartDate":"2025-04-01","payMonth":2,"payDay":28,"yearOffset":1}}`, "separate")
	if status != 200 {
		t.Fatal(status)
	}
	status, v := requestAPI(t, h, c, "", "GET", "/api/salary-calendar?month=2026-02", "", "")
	if status != 200 || v["settings"].(map[string]any)["start_date"] != "2024-01-01" || len(v["events"].([]any)) != 1 {
		t.Fatal("原始入职日或月历奖金丢失")
	}
}

// TestCalendarOnlySalary 验证只有日历的旧账号保存储蓄后不丢失工资和出勤。
func TestCalendarOnlySalary(t *testing.T) {
	db, h, c := apiFixture(t)
	_, err := db.Exec(`INSERT INTO salary_settings(user_id,settings) VALUES(1,'{"monthly_salary":1234500}');
 INSERT INTO salary_day_records(user_id,date,day_status) VALUES(1,'2026-03-10','annual_leave')`)
	if err != nil {
		t.Fatal(err)
	}
	status, v := requestAPI(t, h, c, "", "PATCH", "/api/income", `{"version":0,"monthlySavings":200}`, "savings")
	if status != 200 || v["income"].(map[string]any)["monthly_salary"] != float64(1234500) {
		t.Fatal(status)
	}
	payload := strings.Replace(salarySettingsPayload(1, 22000, 31), "{", `{"incomeVersion":0,`, 1)
	status, _ = requestAPI(t, h, c, "", "PUT", "/api/salary-calendar/settings", payload, "stale-salary")
	if status != 409 {
		t.Fatal("过期版本未被拦截", status)
	}
	status, v = requestAPI(t, h, c, "", "GET", "/api/salary-calendar?month=2026-03", "", "")
	if status != 200 || v["days"].([]any)[9].(map[string]any)["record"] == nil {
		t.Fatal("出勤标记丢失")
	}
}
