// 薪资日历数据库测试：验证建表、版本触发器和已有备份源的增量捕获。

package database

import (
	"context"
	"strings"
	"testing"
)

// TestSalaryCalendarSchemaAndVersionTriggers 验证薪资表建表、版本递增和重新打开后的数据保留。
func TestSalaryCalendarSchemaAndVersionTriggers(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"salary_settings", "salary_day_records"} {
		var count int
		if err := db.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&count); err != nil {
			t.Fatalf("salary table %s: %v", table, err)
		}
		if _, ok := findBackupTable(table); !ok {
			t.Fatalf("backup missing %s", table)
		}
	}
	execBackupTest(t, db, `INSERT INTO users(id,email,display_name,password_hash,password_salt) VALUES(1,'salary@example.com','薪资','hash','salt')`)
	execBackupTest(t, db, `INSERT INTO salary_settings(user_id,settings) VALUES(1,'{"monthly_salary":1000000}')`)
	execBackupTest(t, db, `INSERT INTO salary_day_records(user_id,date,day_status) VALUES(1,'2026-12-18','workday')`)
	execBackupTest(t, db, `UPDATE salary_settings SET settings='{"monthly_salary":2000000}' WHERE user_id=1`)
	execBackupTest(t, db, `UPDATE salary_day_records SET day_status='off' WHERE user_id=1 AND date='2026-12-18'`)
	var settingsVersion, dayVersion int
	if err := db.QueryRow(`SELECT version FROM salary_settings WHERE user_id=1`).Scan(&settingsVersion); err != nil || settingsVersion != 2 {
		t.Fatalf("settings version=%d err=%v", settingsVersion, err)
	}
	if err := db.QueryRow(`SELECT version FROM salary_day_records WHERE user_id=1 AND date='2026-12-18'`).Scan(&dayVersion); err != nil || dayVersion != 2 {
		t.Fatalf("day version=%d err=%v", dayVersion, err)
	}
	db.Close()
	db, err = Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var settings string
	if err := db.QueryRow(`SELECT settings FROM salary_settings WHERE user_id=1`).Scan(&settings); err != nil || settings == "" {
		t.Fatalf("settings lost: %q %v", settings, err)
	}
}

// TestExistingBackupAddsCaptureForSalaryTables 验证已有备份源补装薪资表捕获触发器并保留源身份。
func TestExistingBackupAddsCaptureForSalaryTables(t *testing.T) {
	db, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	execBackupTest(t, db, `INSERT INTO users(id,email,display_name,password_hash,password_salt) VALUES(1,'salary@example.com','薪资','hash','salt')`)
	source, err := EnableBackup(context.Background(), db)
	if err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"salary_settings", "salary_day_records"} {
		for _, op := range []string{"insert", "update", "delete"} {
			if _, err = db.Exec("DROP TRIGGER backup_capture_" + table + "_" + op); err != nil {
				t.Fatal(err)
			}
		}
	}
	execBackupTest(t, db, `DELETE FROM backup_outbox`)
	execBackupTest(t, db, `INSERT INTO salary_settings(user_id,settings) VALUES(1,'{"monthly_salary":1000000}')`)
	execBackupTest(t, db, `INSERT INTO salary_day_records(user_id,date,day_status) VALUES(1,'2026-12-18','workday')`)
	again, err := EnableBackup(context.Background(), db)
	if err != nil {
		t.Fatal(err)
	}
	if again != source {
		t.Fatal("source identity changed")
	}
	var count int
	if err := db.QueryRow(`SELECT COUNT(*) FROM backup_outbox WHERE table_name IN ('salary_settings','salary_day_records')`).Scan(&count); err != nil || count != 2 {
		t.Fatalf("salary rows not seeded: %d %v", count, err)
	}
	execBackupTest(t, db, `UPDATE salary_settings SET settings='{"monthly_salary":2000000}' WHERE user_id=1`)
	execBackupTest(t, db, `UPDATE salary_day_records SET day_status='off' WHERE user_id=1 AND date='2026-12-18'`)
	if err := db.QueryRow(`SELECT COUNT(*) FROM backup_outbox WHERE table_name IN ('salary_settings','salary_day_records')`).Scan(&count); err != nil || count < 4 {
		t.Fatalf("salary updates not captured: %d %v", count, err)
	}
	var latestSettings, latestDay string
	if err := db.QueryRow(`SELECT row_data FROM backup_outbox WHERE table_name='salary_settings' ORDER BY sequence DESC LIMIT 1`).Scan(&latestSettings); err != nil || latestSettings == "" {
		t.Fatalf("salary settings event missing: %q %v", latestSettings, err)
	}
	if err := db.QueryRow(`SELECT row_data FROM backup_outbox WHERE table_name='salary_day_records' ORDER BY sequence DESC LIMIT 1`).Scan(&latestDay); err != nil || latestDay == "" {
		t.Fatalf("salary day event missing: %q %v", latestDay, err)
	}
	if !strings.Contains(latestSettings, `"version":2`) || !strings.Contains(latestSettings, `2000000`) {
		t.Fatalf("latest settings event=%s", latestSettings)
	}
	if !strings.Contains(latestDay, `"version":2`) || !strings.Contains(latestDay, `"day_status":"off"`) {
		t.Fatalf("latest day event=%s", latestDay)
	}
}
