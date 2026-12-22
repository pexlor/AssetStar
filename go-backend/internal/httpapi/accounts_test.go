package httpapi

import (
	"assetstar-go/internal/database"
	"context"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

// TestAccountLifecycle 验证整理不会改变总额，预览不落库、重复确认只记一次且可以撤销。
func TestAccountLifecycle(t *testing.T) {
	db, h, c := apiFixture(t)
	if _, err := db.Exec(`INSERT INTO assets(user_id,name,category,amount,currency) VALUES(1,'活期','deposit',10450000,'CNY'),(1,'定期','deposit',5000000,'CNY'),(2,'他人','deposit',100,'CNY');
 INSERT INTO asset_history(user_id,snapshot_date,total_cny,trigger) VALUES(1,'2020-01-01',99,'old')`); err != nil {
		t.Fatal(err)
	}
	// call 检查每次请求结果再返回响应。
	call := func(method, path, body, key string, want int) map[string]any {
		t.Helper()
		s, v := requestAPI(t, h, c, "", method, path, body, key)
		if s != want {
			t.Fatalf("%s %d %v", body, s, v)
		}
		return v
	}
	// check 检查账本实际持久化结果。
	check := func(q string, want int) {
		t.Helper()
		var n int
		if err := db.QueryRow(q).Scan(&n); err != nil || n != want {
			t.Fatalf("%s: %d %v", q, n, err)
		}
	}
	const ac = "/api/accounts"
	const ch = "/api/asset-changes"
	forecast := call("GET", "/api/forecast?years=3", "", "", 200)
	if forecast["state"] != "ready" {
		t.Fatal(forecast)
	}
	first := call("GET", ac, "", "", 200)
	if first["total_cny"] != float64(15450000) || len(first["assets"].([]any)) != 2 {
		t.Fatal(first)
	}
	call("POST", ac, `{"name":"工资卡","kind":"bank"}`, "create", 201)
	call("POST", ac, `{"name":"工资卡","kind":"bank"}`, "duplicate", 409)
	const move = `{"kind":"assign","account_id":1,"account_version":1,"items":[{"id":1,"version":1,"link_id":0},{"id":2,"version":1,"link_id":0}]}`
	call("POST", ch, strings.Replace(move, `"id":2`, `"id":3`, 1), "foreign", 404)
	allocation := call("POST", ch+"?dryRun=true", move, "", 200)
	impact := allocation["impact"].(map[string]any)
	if impact["delta"] != float64(0) || impact["accounts"].(map[string]any)["1"] != float64(15450000) {
		t.Fatal(impact)
	}
	check("SELECT count(*) FROM asset_account_links", 0)
	call("POST", ch, move, "move", 200)
	call("POST", ch, move, "move", 200)
	call("POST", ch, move, "again", 409)
	check("SELECT count(*) FROM asset_account_links", 2)
	check("SELECT sum(total_cny) FROM account_daily_balances WHERE account_id=1", 15450000)
	check("SELECT sum(version) FROM assets WHERE user_id=1", 2)
	after := call("GET", "/api/forecast?years=3", "", "", 200)
	if !reflect.DeepEqual(forecast["series"], after["series"]) || !reflect.DeepEqual(forecast["retirement"], after["retirement"]) {
		t.Fatal("调整归属改变了预测或退休目标")
	}
	call("PATCH", ac+"/1", `{"version":1,"archive":true}`, "archive", 409)
	const cash = `{"kind":"balance","items":[{"id":1,"version":1,"link_id":1,"observation_id":0,"amount":10468000}]}`
	preview := call("POST", ch+"?dryRun=true", cash, "", 200)
	if preview["impact"].(map[string]any)["delta"] != float64(18000) {
		t.Fatal(preview)
	}
	check("SELECT amount FROM assets WHERE id=1", 10450000)
	call("POST", ch, strings.Replace(cash, "balance", "pending", 1), "pending", 200)
	check("SELECT amount FROM assets WHERE id=1", 10450000)
	call("POST", ch, cash, "stale", 409)
	confirmed := strings.Replace(cash, `"observation_id":0`, `"observation_id":1`, 1)
	result := call("POST", ch, confirmed, "save", 200)
	check("SELECT amount FROM assets WHERE id=1", 10468000)
	check("SELECT total_cny FROM asset_history WHERE snapshot_date>'2020-01-01'", 15468000)
	call("POST", fmt.Sprintf("%s/%.0f/undo", ch, result["id"]), "{}", "undo", 200)
	check("SELECT amount FROM assets WHERE id=1", 10450000)
	check("SELECT total_cny FROM asset_history WHERE snapshot_date='2020-01-01'", 99)
	check("SELECT sum(total_cny) FROM account_daily_balances", 15450000)
	if _, err := database.EnableBackup(context.Background(), db); err != nil {
		t.Fatal(err)
	}
	check("SELECT count(DISTINCT table_name) FROM backup_outbox WHERE table_name IN ('accounts','asset_account_links','asset_observations','change_sets','account_daily_balances')", 5)
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	data, _, err := exportCSV(context.Background(), tx, 1, nil, exportOptions{}, "accounts")
	if err != nil || !strings.Contains(string(data), "工资卡") {
		t.Fatalf("%s %v", data, err)
	}
}

// TestAccountSnapshotAndUndoIsolation 验证相同代码独立归属、逐项舍入、空账户归零、行情变化阻止覆盖。
func TestAccountSnapshotAndUndoIsolation(t *testing.T) {
	db, h, c := apiFixture(t)
	key := 0
	// call 用独立请求键模拟用户正常操作。
	call := func(method, path, body string, want int) map[string]any {
		t.Helper()
		key++
		status, v := requestAPI(t, h, c, "", method, path, body, fmt.Sprint(key))
		if status != want {
			t.Fatalf("%s %d %v", path, status, v)
		}
		return v
	}
	for _, name := range []string{"A", "B"} {
		call("POST", "/api/accounts", `{"name":"`+name+`","kind":"broker"}`, 201)
	}
	for _, id := range []string{"1", "2"} {
		call("POST", "/api/assets", `{"name":"同一证券","category":"stock","code":"ABC","currency":"USD","amount":1.01,"quantity":1,"account_id":`+id+`}`, 201)
	}
	noRate := call("GET", "/api/accounts", "", 200)
	if noRate["complete"] != false || noRate["total_cny"] != float64(0) {
		t.Fatal(noRate)
	}
	if _, err := db.Exec(`INSERT INTO exchange_rates(currency,cny_rate,rate_date) VALUES('USD',7.5,'2026-12-01')`); err != nil {
		t.Fatal(err)
	}
	call("POST", "/api/history", "{}", 200)
	res := call("GET", "/api/accounts", "", 200)
	if res["complete"] != true || res["total_cny"] != float64(1516) {
		t.Fatal(res)
	}
	for _, id := range []string{"1", "2"} {
		history := call("GET", "/api/accounts/history?account_id="+id, "", 200)
		if history["days"].([]any)[0].(map[string]any)["total_cny"] != float64(758) {
			t.Fatal(history)
		}
	}
	call("POST", "/api/asset-changes", `{"kind":"assign","account_id":2,"account_version":1,"items":[{"id":1,"version":1,"link_id":1}]}`, 200)
	days := call("GET", "/api/accounts/history?account_id=1", "", 200)["days"].([]any)
	if len(days) != 1 || days[0].(map[string]any)["total_cny"] != float64(0) {
		t.Fatalf("移出全部资产后当天余额应为零 %v", days)
	}
	call("PATCH", "/api/assets", `{"id":1,"version":1,"amount":5,"quantity":2}`, 200)
	if _, err := db.Exec("UPDATE assets SET amount=600 WHERE id=1"); err != nil {
		t.Fatal(err)
	}
	call("POST", "/api/asset-changes/6/undo", "{}", 409)
	var n int
	if err := db.QueryRow("SELECT amount FROM assets WHERE id=1").Scan(&n); err != nil || n != 600 {
		t.Fatalf("覆盖了新行情 %v %v", n, err)
	}
}

// TestAccountEditPreservesOmittedFields 验证部分更新不会意外清除其他信息，验证账户隔离和历史不重复撤销。
func TestAccountEditPreservesOmittedFields(t *testing.T) {
	db, h, c := apiFixture(t)
	if _, err := db.Exec("INSERT INTO accounts(user_id,name,kind,institution) VALUES(1,'活期','bank','甲'),(2,'外部','other','乙')"); err != nil {
		t.Fatal(err)
	}
	s, v := requestAPI(t, h, c, "", "PATCH", "/api/accounts/1", `{"name":"日用","version":1}`, "rename")
	if s != 200 {
		t.Fatalf("部分更新失败 %d %v", s, v)
	}
	a := v["account"].(map[string]any)
	if a["kind"] != "bank" || a["institution"] != "甲" || a["version"] != float64(2) {
		t.Fatal(a)
	}
	s, _ = requestAPI(t, h, c, "", "PATCH", "/api/accounts/2", `{"archive":true,"version":1}`, "foreign")
	if s != 404 {
		t.Fatalf("跨用户访问 %d", s)
	}
	s, _ = requestAPI(t, h, c, "", "POST", "/api/asset-changes/1/undo", "{}", "undo")
	if s != 200 {
		t.Fatal(s)
	}
	s, _ = requestAPI(t, h, c, "", "POST", "/api/asset-changes/1/undo", "{}", "undo2")
	if s != 409 {
		t.Fatal(s)
	}
}

// TestAccountMissingRateRetainsLastCompleteDay 验证汇率缺失时保留当日最后一组完整快照。
func TestAccountMissingRateRetainsLastCompleteDay(t *testing.T) {
	db, h, c := apiFixture(t)
	for i, currency := range []string{"CNY", "USD"} {
		s, v := requestAPI(t, h, c, "", "POST", "/api/assets", `{"name":"账户现金","category":"deposit","amount":5,"currency":"`+currency+`"}`, fmt.Sprint(i))
		if s != 201 {
			t.Fatal(v)
		}
	}
	var total int
	if err := db.QueryRow("SELECT total_cny FROM account_daily_balances WHERE account_id=0").Scan(&total); err != nil || total != 500 {
		t.Fatalf("缺少汇率后丢失完整快照 %v %v", total, err)
	}
}

// TestAccountLiabilityNetWorthAndReconcile 验证负债扣减净资产、账户快照写入负值且可按正数余额核对。
func TestAccountLiabilityNetWorthAndReconcile(t *testing.T) {
	db, h, c := apiFixture(t)
	status, created := requestAPI(t, h, c, "", "POST", "/api/accounts", `{"name":"房贷账户","kind":"bank"}`, "account")
	if status != 201 {
		t.Fatalf("create account %d %v", status, created)
	}
	accountID := int(created["account"].(map[string]any)["id"].(float64))
	for i, body := range []string{
		fmt.Sprintf(`{"name":"存款","category":"deposit","amount":10000,"currency":"CNY","account_id":%d}`, accountID),
		fmt.Sprintf(`{"name":"房贷","category":"liability","amount":2000,"currency":"CNY","account_id":%d}`, accountID),
	} {
		status, v := requestAPI(t, h, c, "", "POST", "/api/assets", body, fmt.Sprintf("asset-%d", i))
		if status != 201 {
			t.Fatalf("create asset %d %v", status, v)
		}
	}
	status, book := requestAPI(t, h, c, "", "GET", "/api/accounts", "", "")
	if status != 200 || book["total_cny"] != float64(800000) || book["assets_cny"] != float64(1000000) || book["liabilities_cny"] != float64(200000) {
		t.Fatalf("book %d %v", status, book)
	}
	var liability map[string]any
	for _, raw := range book["assets"].([]any) {
		entry := raw.(map[string]any)
		if entry["category"] == "liability" {
			liability = entry
		}
	}
	if liability == nil || liability["cny"] != float64(-200000) {
		t.Fatalf("liability entry %v", liability)
	}
	var history, balance int64
	if err := db.QueryRow(`SELECT total_cny FROM asset_history ORDER BY snapshot_date DESC LIMIT 1`).Scan(&history); err != nil || history != 800000 {
		t.Fatalf("asset history %d %v", history, err)
	}
	if err := db.QueryRow(`SELECT total_cny FROM account_daily_balances WHERE account_id=? AND currency='CNY'`, accountID).Scan(&balance); err != nil || balance != 800000 {
		t.Fatalf("account balance %d %v", balance, err)
	}
	observation := liability["observation"].(map[string]any)
	reconcile := fmt.Sprintf(`{"kind":"balance","items":[{"id":%.0f,"version":%.0f,"link_id":%.0f,"observation_id":%.0f,"amount":250000}]}`,
		liability["id"].(float64), liability["version"].(float64), liability["link_id"].(float64), observation["id"].(float64))
	status, preview := requestAPI(t, h, c, "", "POST", "/api/asset-changes?dryRun=true", reconcile, "")
	impact := preview["impact"].(map[string]any)
	accountDelta := impact["accounts"].(map[string]any)[fmt.Sprint(accountID)]
	if status != 200 || impact["delta"] != float64(-50000) || accountDelta != float64(-50000) {
		t.Fatalf("reconcile preview %d %v", status, preview)
	}
	status, v := requestAPI(t, h, c, "", "POST", "/api/asset-changes", reconcile, "reconcile")
	if status != 200 {
		t.Fatalf("reconcile %d %v", status, v)
	}
	var stored, total int64
	if err := db.QueryRow(`SELECT amount FROM assets WHERE category='liability'`).Scan(&stored); err != nil || stored != 250000 {
		t.Fatalf("stored liability %d %v", stored, err)
	}
	if err := db.QueryRow(`SELECT total_cny FROM asset_history ORDER BY snapshot_date DESC LIMIT 1`).Scan(&total); err != nil || total != 750000 {
		t.Fatalf("history after reconcile %d %v", total, err)
	}
	status, accountHistory := requestAPI(t, h, c, "", "GET", fmt.Sprintf("/api/accounts/history?account_id=%d", accountID), "", "")
	if status != 200 || accountHistory["days"].([]any)[0].(map[string]any)["total_cny"] != float64(750000) {
		t.Fatalf("account history %d %v", status, accountHistory)
	}
}
