package httpapi

import (
	"database/sql"
	"encoding/json"
	"assetstar-go/internal/service"
	"net/http"
)

// freedomPlan 保存人民币月支出（分）、年提取率（基点）和两种测算各自的资产类别。
type freedomPlan struct {
	Monthly   int64    `json:"monthly"`
	Essential int64    `json:"essential"`
	Rate      int      `json:"rate"`
	Invest    []string `json:"invest"`
	Liquid    []string `json:"liquid"`
	Version   *int64   `json:"version"`
}

// validScope 允许清空资产范围，拒绝未知或重复的分类。
func validScope(categories []string) bool {
	seen := map[string]bool{}
	for _, c := range categories {
		switch c {
		case "deposit", "money", "stock", "fund", "housing", "fixed":
			if seen[c] {
				return false
			}
			seen[c] = true
		default:
			return false
		}
	}
	return categories != nil
}

// readFreedom 未设置时返回版本零，示例预算仅用于首次试算。
func readFreedom(q service.Queryer, uid int64) (freedomPlan, error) {
	var raw string
	var version int64
	err := q.QueryRow("SELECT settings,version FROM freedom_settings WHERE user_id=?", uid).Scan(&raw, &version)
	if err == sql.ErrNoRows {
		return freedomPlan{Monthly: 1000000, Essential: 600000, Rate: 400, Invest: []string{"deposit", "money", "stock", "fund"}, Liquid: []string{"deposit"}, Version: &version}, nil
	}
	if err != nil {
		return freedomPlan{}, err
	}
	var p freedomPlan
	err = json.Unmarshal([]byte(raw), &p)
	p.Version = &version
	return p, err
}

// freedom 只读写当前用户的情景参数，不改动资产、历史或退休目标。
func (a *app) freedom(w http.ResponseWriter, r *http.Request) {
	u := a.need(w, r)
	if u == nil {
		return
	}
	if r.Method == http.MethodGet {
		p, err := readFreedom(a.db, u.ID)
		if err != nil {
			writeAPIError(w, err)
			return
		}
		out(w, 200, p)
		return
	}
	if r.Method != http.MethodPut {
		apiError(w, 405, "method_not_allowed", "方法不允许")
		return
	}
	var p freedomPlan
	o, err := mutationInput(r, u, &p)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	if p.Monthly < 1 || p.Monthly > 10000000000 || p.Essential < 1 || p.Essential > p.Monthly || p.Rate < 1 || p.Rate > 10000 || !validScope(p.Invest) || !validScope(p.Liquid) {
		writeAPIError(w, badRequest("请检查月支出、提取率和资产类别"))
		return
	}
	// 在同一事务校验版本并保存，防止多设备覆盖彼此的设置。
	a.mutate(w, r, o, func(tx *sql.Tx) (service.MutationResult, error) {
		current, err := readFreedom(tx, u.ID)
		if err != nil {
			return service.MutationResult{}, err
		}
		if err = checkVersion(p.Version, *current.Version); err != nil {
			return service.MutationResult{}, err
		}
		version := *current.Version + 1
		p.Version = &version
		raw, err := json.Marshal(p)
		if err != nil {
			return service.MutationResult{}, err
		}
		_, err = tx.Exec(`INSERT INTO freedom_settings(user_id,settings) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET settings=excluded.settings,version=version+1,updated_at=CURRENT_TIMESTAMP`, u.ID, string(raw))
		if err != nil {
			return service.MutationResult{}, err
		}
		return mutationJSON(200, p)
	})
}
