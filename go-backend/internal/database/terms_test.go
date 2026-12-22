package database

import (
	"context"
	"testing"
)

// TestLegacyTermsMigration 验证老账本迁移、触发器刷新与重复启动。
func TestLegacyTermsMigration(t *testing.T) {
	db := backupTestDB(t)
	ctx := context.Background()
	execBackupTest(t, db, "INSERT INTO assets(name,category,amount) VALUES('定存','deposit',19999)")
	if _, err := EnableBackup(ctx, db); err != nil {
		t.Fatal(err)
	}
	old, _ := findBackupTable("assets")
	old.columns = old.columns[:len(old.columns)-2]
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err = installCapture(ctx, tx, old); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	execBackupTest(t, db, "ALTER TABLE assets DROP COLUMN due_date; ALTER TABLE assets DROP COLUMN debt_rate")
	for i := 0; i < 2; i++ {
		if err = migrateTerms(db); err != nil {
			t.Fatal(err)
		}
		if _, err = EnableBackup(ctx, db); err != nil {
			t.Fatal(err)
		}
	}
	var count int
	if err = db.QueryRow("SELECT COUNT(*) FROM assets WHERE due_date='' AND debt_rate=0 AND amount=19999").Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
	execBackupTest(t, db, "UPDATE assets SET due_date='2028-01-01'")
	if err = db.QueryRow("SELECT COUNT(*) FROM backup_outbox WHERE table_name='assets' AND json_extract(row_data,'$.due_date')='2028-01-01'").Scan(&count); err != nil || count == 0 {
		t.Fatal(count, err)
	}
}
