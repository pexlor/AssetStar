package httpapi

import (
	"database/sql"
	"net/http"
	"strconv"

	"assetstar-go/internal/service"
)

// accountRead 在同一账本事务读取本人账户、变更记录或分账户日汇总。
func (a *app) accountRead(w http.ResponseWriter, r *http.Request) {
	u := a.need(w, r)
	if u == nil {
		return
	}
	tx, err := a.db.BeginTx(r.Context(), nil)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	defer tx.Rollback()
	var result any
	switch r.URL.Path {
	case "/api/accounts":
		result, err = service.ReadAccounts(tx, u.ID)
	case "/api/asset-changes":
		var before int64
		if raw := r.URL.Query().Get("before"); raw != "" {
			before, err = strconv.ParseInt(raw, 10, 64)
			if err != nil || before <= 0 {
				writeAPIError(w, badRequest("无效游标"))
				return
			}
		}
		list, e := service.ChangeHistory(tx, u.ID, before)
		err = e
		result = map[string]any{"changes": list}
	case "/api/accounts/history":
		id, e := strconv.ParseInt(r.URL.Query().Get("account_id"), 10, 64)
		if e != nil || id < 0 {
			writeAPIError(w, badRequest("无效账户"))
			return
		}
		rows, e := tx.Query("SELECT snapshot_date,sum(total_cny) FROM account_daily_balances WHERE user_id=? AND account_id=? GROUP BY snapshot_date ORDER BY snapshot_date DESC LIMIT 365", u.ID, id)
		if e != nil {
			writeAPIError(w, e)
			return
		}
		defer rows.Close()
		days := []map[string]any{}
		for rows.Next() {
			var date string
			var amount int64
			if e = rows.Scan(&date, &amount); e != nil {
				writeAPIError(w, e)
				return
			}
			days = append(days, map[string]any{"date": date, "total_cny": amount})
		}
		err = rows.Err()
		result = map[string]any{"days": days}
	}
	if err != nil {
		writeAPIError(w, err)
		return
	}
	out(w, 200, result)
}

// accountWrite 复用原有幂等键、事务预览和权限检查。核对金额以原币最小单位提交。
func (a *app) accountWrite(w http.ResponseWriter, r *http.Request) {
	u := a.need(w, r)
	if u == nil {
		return
	}
	var repayment service.Repayment
	var acc service.AccountInput
	var change service.ChangeRequest
	var input any = &change
	switch r.Pattern {
	case "POST /api/repayments":
		input = &repayment
	case "POST /api/accounts", "PATCH /api/accounts/{id}":
		input = &acc
	case "POST /api/asset-changes/{id}/undo":
		input = &struct{}{}
	}
	opts, err := mutationInput(r, u, input)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	var id int64
	if raw := r.PathValue("id"); raw != "" {
		id, err = strconv.ParseInt(raw, 10, 64)
		if err != nil || id < 1 {
			writeAPIError(w, badRequest("无效编号"))
			return
		}
	}
	a.mutate(w, r, opts /* 在单次事务中处理账户编辑、批量确认或反向变更。 */, func(tx *sql.Tx) (service.MutationResult, error) {
		var c service.ChangeSet
		var e error
		var before service.AccountBook
		if opts.DryRun {
			before, e = service.ReadAccounts(tx, u.ID)
			if e != nil {
				return service.MutationResult{}, e
			}
		}
		status := 200
		switch r.Pattern {
		case "POST /api/repayments":
			c, e = service.Repay(tx, u.ID, repayment)
		case "POST /api/accounts", "PATCH /api/accounts/{id}":
			if id == 0 {
				status = 201
			}
			c, e = service.SaveAccount(tx, u.ID, id, acc)
		case "POST /api/asset-changes/{id}/undo":
			c, e = service.UndoLatest(tx, u.ID, id)
		default:
			c, e = service.ApplyChanges(tx, u.ID, change)
		}
		if e != nil {
			return service.MutationResult{}, e
		}
		if opts.DryRun {
			after, err := service.ReadAccounts(tx, u.ID)
			if err != nil {
				return service.MutationResult{}, err
			}
			c.Impact = service.CompareAccounts(before, after)
		}
		return mutationJSON(status, c)
	})
}
