// 薪资日历 HTTP 接口：读取月历与实时收入，保存计薪配置和每日出勤标记。

package httpapi

import (
	"database/sql"
	"net/http"
	"time"

	"assetstar-go/internal/service"
)

// salaryCalendarResponse 在薪资月历之外补充金额单位标记。
type salaryCalendarResponse struct {
	service.SalaryCalendar
	MoneyUnit string `json:"moneyUnit"`
}

// salaryDayRequest 描述按日期写入出勤标记的请求。
type salaryDayRequest struct {
	Date string `json:"date"`
	service.SalaryDayInput
}

// salaryDayDeleteRequest 描述清除某天出勤标记所需的日期与版本。
type salaryDayDeleteRequest struct {
	Date    string `json:"date"`
	Version *int64 `json:"version"`
}

// salaryCalendar 处理薪资日历读取请求，返回指定月份月历和当前收入汇总。
func (a *app) salaryCalendar(w http.ResponseWriter, r *http.Request) {
	u := a.need(w, r)
	if u == nil {
		return
	}
	if r.Method != http.MethodGet {
		apiError(w, 405, "method_not_allowed", "方法不允许")
		return
	}
	calendar, err := service.ReadSalaryCalendar(a.db, u.ID, r.URL.Query().Get("month"), time.Now())
	if err != nil {
		writeAPIError(w, err)
		return
	}
	out(w, 200, salaryCalendarResponse{SalaryCalendar: calendar, MoneyUnit: "minor"})
}

// salaryCalendarSettings 校验配置版本后保存完整计薪设置，并返回最新版本。
func (a *app) salaryCalendarSettings(w http.ResponseWriter, r *http.Request) {
	u := a.need(w, r)
	if u == nil {
		return
	}
	if r.Method != http.MethodPut {
		apiError(w, 405, "method_not_allowed", "方法不允许")
		return
	}
	var x service.SalarySettingsInput
	o, err := mutationInput(r, u, &x)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	a.mutate(w, r, o, func(tx *sql.Tx) (service.MutationResult, error) {
		// 校验版本后保存完整配置，并返回保存后的设置。
		current, err := service.ReadSalarySettings(tx, u.ID)
		if err != nil {
			return service.MutationResult{}, err
		}
		if err = checkVersion(x.Version, current.Version); err != nil {
			return service.MutationResult{}, err
		}
		saved, err := service.SaveSalarySettings(tx, u.ID, x)
		if err != nil {
			return service.MutationResult{}, err
		}
		return mutationJSON(200, map[string]any{"settings": saved, "dryRun": o.DryRun})
	})
}

// salaryCalendarDays 根据请求方法写入或清除某天的出勤标记。
func (a *app) salaryCalendarDays(w http.ResponseWriter, r *http.Request) {
	u := a.need(w, r)
	if u == nil {
		return
	}
	switch r.Method {
	case http.MethodPut:
		a.saveSalaryDay(w, r, u)
	case http.MethodDelete:
		a.deleteSalaryDay(w, r, u)
	default:
		apiError(w, 405, "method_not_allowed", "方法不允许")
	}
}

// saveSalaryDay 校验日期与版本后保存某天的出勤标记。
func (a *app) saveSalaryDay(w http.ResponseWriter, r *http.Request, u *user) {
	var x salaryDayRequest
	o, err := mutationInput(r, u, &x)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	if err = service.ValidateSalaryDate(x.Date); err != nil {
		writeAPIError(w, err)
		return
	}
	a.mutate(w, r, o, func(tx *sql.Tx) (service.MutationResult, error) {
		// 校验出勤标记版本后创建或更新记录。
		current, err := service.GetSalaryDay(tx, u.ID, x.Date)
		if err != nil {
			return service.MutationResult{}, err
		}
		var version int64
		if current != nil {
			version = current.Version
		}
		if err = checkVersion(x.Version, version); err != nil {
			return service.MutationResult{}, err
		}
		saved, err := service.SaveSalaryDay(tx, u.ID, x.Date, x.SalaryDayInput)
		if err != nil {
			return service.MutationResult{}, err
		}
		return mutationJSON(200, map[string]any{"record": saved, "dryRun": o.DryRun})
	})
}

// deleteSalaryDay 校验日期与版本后清除某天的出勤标记。
func (a *app) deleteSalaryDay(w http.ResponseWriter, r *http.Request, u *user) {
	var x salaryDayDeleteRequest
	o, err := mutationInput(r, u, &x)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	if err = service.ValidateSalaryDate(x.Date); err != nil {
		writeAPIError(w, err)
		return
	}
	a.mutate(w, r, o, func(tx *sql.Tx) (service.MutationResult, error) {
		// 核对记录存在且版本一致后删除出勤标记。
		current, err := service.GetSalaryDay(tx, u.ID, x.Date)
		if err != nil {
			return service.MutationResult{}, err
		}
		if current == nil {
			return service.MutationResult{}, &service.APIError{Status: 404, Code: "not_found", Message: "该日期没有出勤标记"}
		}
		if err = checkVersion(x.Version, current.Version); err != nil {
			return service.MutationResult{}, err
		}
		if err = service.DeleteSalaryDay(tx, u.ID, x.Date); err != nil {
			return service.MutationResult{}, err
		}
		return mutationJSON(200, map[string]any{"date": x.Date, "deleted": true, "dryRun": o.DryRun})
	})
}

// confirmReceipt 复用幂等事务提交工资单到账与可选的资产入账。
func (a *app) confirmReceipt(w http.ResponseWriter, r *http.Request) {
	u := a.need(w, r)
	if u == nil {
		return
	}
	var x service.ReceiptInput
	o, err := mutationInput(r, u, &x)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	a.mutate(w, r, o, func(tx *sql.Tx) (service.MutationResult, error) {
		// 失败或预览时由事务层整体回滚。
		c, err := service.ConfirmReceipt(tx, u.ID, x)
		if err != nil {
			return service.MutationResult{}, err
		}
		return mutationJSON(200, c)
	})
}
