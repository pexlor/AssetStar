package database

import (
	"database/sql"
	"path/filepath"
	"testing"
)

// TestAccountUpgradePreservesLegacyLedger 从账户功能上线前的真实表结构连续打开两次，验证金额、份额、计划和归档未被回填改动。
func TestAccountUpgradePreservesLegacyLedger(t *testing.T) {
	dir := t.TempDir()
	db, err := sql.Open("sqlite3", filepath.Join(dir, "assetstar.db"))
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(schema + marketCacheSchema + `
 INSERT INTO users(email,display_name,password_hash,password_salt) VALUES('legacy@example.com','旧用户','','');
 INSERT INTO assets(user_id,name,category,amount,currency,code,quantity,version) VALUES(1,'基金','fund',998877,'USD','ABC',30.75,9);
 INSERT INTO assets(user_id,name,category,amount,archived_at) VALUES(1,'归档','deposit',123,'2026-01-02');
 INSERT INTO asset_history(user_id,snapshot_date,total_cny,trigger) VALUES(1,'2026-01-01',999,'asset_change');
 INSERT INTO income_settings(user_id,monthly_salary) VALUES(1,54321);
 INSERT INTO retirement_goal_items(user_id,name,category,amount) VALUES(1,'目标','fixed',123456789);
 `)
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		db, err = Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		var ok int
		err = db.QueryRow(`SELECT (SELECT count(*) FROM assets)=2 AND
 EXISTS(SELECT 1 FROM assets WHERE id=1 AND amount=998877 AND quantity=30.75 AND version=9 AND currency='USD') AND
 EXISTS(SELECT 1 FROM assets WHERE id=2 AND archived_at='2026-01-02') AND
 (SELECT total_cny FROM asset_history)=999 AND (SELECT amount FROM retirement_goal_items)=123456789 AND
 (SELECT monthly_salary FROM income_settings)=54321 AND NOT EXISTS(SELECT 1 FROM asset_account_links) AND
 NOT EXISTS(SELECT 1 FROM account_daily_balances)`).Scan(&ok)
		db.Close()
		if err != nil || ok != 1 {
			t.Fatalf("原账本变化 %d %v", ok, err)
		}
	}
}
