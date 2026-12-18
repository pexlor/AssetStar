// 薪资日历接口测试：覆盖配置持久化、版本冲突、出勤标记和幂等重放。

package httpapi

import (
	"encoding/json"
	"fmt"
	"testing"
)

// salarySettingsPayload 构造薪资设置写入请求，金额字段使用主货币单位。
func salarySettingsPayload(version int64, monthlySalary float64, payday int) string {
	payload := map[string]any{
		"version":            version,
		"monthlySalary":      monthlySalary,
		"workStartMinutes":   9 * 60,
		"workEndMinutes":     18*60 + 30,
		"breaks":             []map[string]any{{"name": "午休", "startMinutes": 12 * 60, "endMinutes": 13 * 60}},
		"workdays":           []int{1, 2, 3, 4, 5},
		"overtimeMultiplier": 2,
		"earlyOffWeekdays":   []any{},
		"earlyOffDates":      []any{},
		"payday":             payday,
		"startDate":          "2025-01-01",
		"payroll": map[string]any{
			"isEnabled":                true,
			"displayNet":               true,
			"city":                     "custom",
			"socialBaseMode":           "custom",
			"socialBase":               10000,
			"socialBaseMin":            0,
			"socialBaseMax":            0,
			"housingFundBaseMode":      "same_as_social_base",
			"housingFundBase":          10000,
			"housingFundBaseMin":       0,
			"housingFundBaseMax":       0,
			"pensionPercent":           8,
			"medicalPercent":           2,
			"medicalFixedAmount":       0,
			"unemploymentPercent":      0.5,
			"housingFundPercent":       7,
			"specialDeductions":        0,
			"otherDeductions":          0,
			"socialInsuranceStartMode": "hire_month",
		},
	}
	raw, _ := json.Marshal(payload)
	return string(raw)
}

// TestSalaryCalendarSettingsVersioning 验证读取继承、保存、幂等重放、冲突和预览回滚。
func TestSalaryCalendarSettingsVersioning(t *testing.T) {
	db, h, c := apiFixture(t)
	if _, err := db.Exec(`INSERT INTO income_settings(user_id,monthly_salary) VALUES(1,1200000)`); err != nil {
		t.Fatal(err)
	}
	status, v := requestAPI(t, h, c, "", "GET", "/api/salary-calendar?month=2026-12", "", "")
	if status != 200 || v["moneyUnit"] != "minor" || v["month"] != "2026-12" {
		t.Fatalf("read %d %v", status, v)
	}
	settings := v["settings"].(map[string]any)
	if settings["monthly_salary"].(float64) != 1200000 || settings["version"].(float64) != 0 {
		t.Fatalf("inherited settings=%v", settings)
	}
	if days := v["days"].([]any); len(days) != 31 {
		t.Fatalf("days=%d", len(days))
	}

	payload := salarySettingsPayload(0, 12000.5, 15)
	status, v = requestAPI(t, h, c, "", "PUT", "/api/salary-calendar/settings", payload, "salary-settings-1")
	if status != 200 {
		t.Fatalf("save %d %v", status, v)
	}
	saved := v["settings"].(map[string]any)
	if saved["version"].(float64) != 1 || saved["monthly_salary"].(float64) != 1200050 || saved["payday"].(float64) != 15 {
		t.Fatalf("saved=%v", saved)
	}
	status, replay := requestAPI(t, h, c, "", "PUT", "/api/salary-calendar/settings", payload, "salary-settings-1")
	if status != 200 || replay["settings"].(map[string]any)["version"].(float64) != 1 {
		t.Fatalf("replay %d %v", status, replay)
	}
	status, v = requestAPI(t, h, c, "", "PUT", "/api/salary-calendar/settings", salarySettingsPayload(1, 12000.5, 20), "salary-settings-2")
	if status != 200 || v["settings"].(map[string]any)["version"].(float64) != 2 {
		t.Fatalf("update %d %v", status, v)
	}
	status, _ = requestAPI(t, h, c, "", "PUT", "/api/salary-calendar/settings", salarySettingsPayload(1, 13000, 20), "salary-settings-3")
	if status != 409 {
		t.Fatalf("stale version status=%d", status)
	}
	status, v = requestAPI(t, h, c, "", "PUT", "/api/salary-calendar/settings?dryRun=true", salarySettingsPayload(2, 15000, 20), "")
	if status != 200 || v["dryRun"] != true || v["settings"].(map[string]any)["version"].(float64) != 3 {
		t.Fatalf("preview %d %v", status, v)
	}
	status, v = requestAPI(t, h, c, "", "GET", "/api/salary-calendar?month=2026-12", "", "")
	settings = v["settings"].(map[string]any)
	if status != 200 || settings["version"].(float64) != 2 || settings["monthly_salary"].(float64) != 1200050 || settings["payday"].(float64) != 20 {
		t.Fatalf("preview changed settings=%v", settings)
	}
}

// TestSalaryCalendarDayMarksAndBearer 验证出勤标记写入、删除、版本校验和写令牌权限。
func TestSalaryCalendarDayMarksAndBearer(t *testing.T) {
	db, h, c := apiFixture(t)
	if _, err := db.Exec(`INSERT INTO income_settings(user_id,monthly_salary) VALUES(1,1000000)`); err != nil {
		t.Fatal(err)
	}
	payload := `{"date":"2026-12-18","version":0,"status":"personal_leave_part","leaveStartMinutes":840,"leaveEndMinutes":960}`
	status, v := requestAPI(t, h, c, "", "PUT", "/api/salary-calendar/days", payload, "day-1")
	if status != 200 {
		t.Fatalf("save day %d %v", status, v)
	}
	record := v["record"].(map[string]any)
	if record["version"].(float64) != 1 || record["leave_start_minutes"].(float64) != 840 || record["status"] != "personal_leave_part" {
		t.Fatalf("record=%v", record)
	}
	status, v = requestAPI(t, h, c, "", "GET", "/api/salary-calendar?month=2026-12", "", "")
	if status != 200 {
		t.Fatalf("read %d %v", status, v)
	}
	var marked map[string]any
	for _, raw := range v["days"].([]any) {
		day := raw.(map[string]any)
		if day["date"] == "2026-12-18" {
			marked = day
		}
	}
	if marked == nil || marked["record"] == nil || marked["record"].(map[string]any)["status"] != "personal_leave_part" {
		t.Fatalf("calendar day=%v", marked)
	}
	payout := v["month_payout"].(map[string]any)
	if payout["leave_deduction"].(float64) <= 0 {
		t.Fatalf("partial leave did not reduce payout: %v", payout)
	}

	token := issueToken(t, h, c, "write")
	update := `{"date":"2026-12-18","version":1,"status":"workday"}`
	status, v = requestAPI(t, h, nil, token, "PUT", "/api/salary-calendar/days", update, "day-2")
	if status != 200 || v["record"].(map[string]any)["version"].(float64) != 2 {
		t.Fatalf("update day %d %v", status, v)
	}
	status, _ = requestAPI(t, h, nil, token, "DELETE", "/api/salary-calendar/days", `{"date":"2026-12-18","version":1}`, "day-3")
	if status != 409 {
		t.Fatalf("stale delete status=%d", status)
	}
	status, v = requestAPI(t, h, nil, token, "DELETE", "/api/salary-calendar/days", `{"date":"2026-12-18","version":2}`, "day-4")
	if status != 200 || v["deleted"] != true {
		t.Fatalf("delete day %d %v", status, v)
	}
	status, _ = requestAPI(t, h, nil, token, "DELETE", "/api/salary-calendar/days", `{"date":"2026-12-18","version":2}`, "day-5")
	if status != 404 {
		t.Fatalf("repeat delete status=%d", status)
	}

	readToken := issueToken(t, h, c, "read")
	status, _ = requestAPI(t, h, nil, readToken, "PUT", "/api/salary-calendar/days", `{"date":"2026-12-19","version":0,"status":"off"}`, "day-6")
	if status != 403 {
		t.Fatalf("read token write status=%d", status)
	}
	status, _ = requestAPI(t, h, c, "", "PUT", "/api/salary-calendar/days", fmt.Sprintf(`{"date":"2026-12-19","version":0,"status":"bad"}`), "day-7")
	if status != 400 {
		t.Fatalf("invalid status=%d", status)
	}
	status, _ = requestAPI(t, h, c, "", "GET", "/api/salary-calendar?month=2026-13", "", "")
	if status != 400 {
		t.Fatalf("invalid month status=%d", status)
	}
}
