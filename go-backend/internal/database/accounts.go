package database

import (
	"database/sql"
	"fmt"
)

// accountSchema 仅添加账户附表。旧资产没有归属记录，读取时自动进入待分配区。
const accountSchema = `
CREATE TABLE accounts(
 id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 name TEXT NOT NULL,kind TEXT NOT NULL,institution TEXT NOT NULL DEFAULT '',version INTEGER NOT NULL DEFAULT 1,
 archived_at TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE UNIQUE INDEX active_account_name ON accounts(user_id,name COLLATE NOCASE) WHERE archived_at IS NULL;
CREATE TABLE asset_account_links(
 id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,account_id INTEGER NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,ended_at TEXT NOT NULL DEFAULT '');
CREATE UNIQUE INDEX current_account_link ON asset_account_links(user_id,asset_id) WHERE ended_at='';
CREATE TABLE asset_observations(
 id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,source TEXT NOT NULL,
 amount INTEGER NOT NULL,currency TEXT NOT NULL,quantity REAL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX latest_observation ON asset_observations(user_id,asset_id,id);
CREATE TABLE change_sets(
 id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 kind TEXT NOT NULL,payload TEXT NOT NULL,undo_of INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX account_activity ON change_sets(user_id,id);
CREATE UNIQUE INDEX reverse_once ON change_sets(user_id,undo_of) WHERE undo_of>0;
CREATE TABLE account_daily_balances(
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,snapshot_date TEXT NOT NULL,account_id INTEGER NOT NULL,
 currency TEXT NOT NULL,amount INTEGER NOT NULL,total_cny INTEGER NOT NULL,rate_date TEXT NOT NULL,
 PRIMARY KEY(user_id,snapshot_date,account_id,currency));
`

// migrateAccounts 在事务中升级并校验账户表。失败时保留原版本和原账本。
func migrateAccounts(db *sql.DB) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var v int
	if err = tx.QueryRow("PRAGMA user_version").Scan(&v); err != nil {
		return err
	}
	if v > 1 {
		return fmt.Errorf("不支持的账本版本 %d", v)
	}
	if v == 0 {
		if _, err = tx.Exec(accountSchema + "PRAGMA user_version=1;"); err != nil {
			return err
		}
	}
	for _, table := range backupTables {
		if !isAccountTable(table.name) {
			continue
		}
		rows, e := tx.Query("SELECT " + joinQuoted(table.columns) + " FROM " + quoteIdent(table.name) + " LIMIT 0")
		if e != nil {
			return e
		}
		rows.Close()
	}
	return tx.Commit()
}

// isAccountTable 标记可在已有备份上安全新增的账户表。
func isAccountTable(name string) bool {
	switch name {
	case "accounts", "asset_account_links", "asset_observations", "change_sets", "account_daily_balances":
		return true
	}
	return false
}
