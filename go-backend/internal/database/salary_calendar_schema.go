// 薪资日历表结构：保存计薪配置和每日出勤标记，通过 version 支持乐观锁。

package database

const salaryCalendarSchema = `
CREATE TABLE IF NOT EXISTS salary_settings(user_id INTEGER PRIMARY KEY,settings TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS salary_day_records(user_id INTEGER NOT NULL,date TEXT NOT NULL,day_status TEXT NOT NULL,leave_start_minutes INTEGER NOT NULL DEFAULT 0,leave_end_minutes INTEGER NOT NULL DEFAULT 0,version INTEGER NOT NULL DEFAULT 1,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(user_id,date),FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE);
CREATE TRIGGER IF NOT EXISTS salary_settings_version AFTER UPDATE ON salary_settings WHEN NEW.version=OLD.version BEGIN UPDATE salary_settings SET version=OLD.version+1 WHERE user_id=NEW.user_id; END;
CREATE TRIGGER IF NOT EXISTS salary_day_records_version AFTER UPDATE ON salary_day_records WHEN NEW.version=OLD.version BEGIN UPDATE salary_day_records SET version=OLD.version+1 WHERE user_id=NEW.user_id AND date=NEW.date; END;
`
