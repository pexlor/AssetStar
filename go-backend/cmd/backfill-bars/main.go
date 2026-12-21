package main

import (
	"assetstar-go/internal/database"
	"assetstar-go/internal/httpapi"
	"context"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

// main 独占已有数据目录，补齐股票和场内基金的历史 K 线。
func main() {
	dir := os.Getenv("DATA_DIR")
	if dir == "" {
		log.Fatal("请设置 DATA_DIR")
	}
	if _, err := os.Stat(filepath.Join(dir, "assetstar.db")); err != nil {
		log.Fatal(err)
	}
	lock, err := database.AcquireDataLock(dir)
	if err != nil {
		log.Fatal(err)
	}
	defer lock.Close()
	db, err := database.Open(dir)
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()
	if err = httpapi.BackfillDailyBars(context.Background(), db, &http.Client{Timeout: 30 * time.Second}); err != nil {
		log.Fatal(err)
	}
	log.Print("日线回填完成")
}
