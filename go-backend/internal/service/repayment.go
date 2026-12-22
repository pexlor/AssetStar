package service

import "database/sql"

// Repayment 以原币分记录本金和利息，未指定存款表示资金来自账本外。
type Repayment struct {
	ID             int64  `json:"id"`
	Version        int64  `json:"version"`
	Principal      int64  `json:"principal"`
	Interest       int64  `json:"interest"`
	DepositID      int64  `json:"deposit_id"`
	DepositVersion int64  `json:"deposit_version"`
	NextDate       string `json:"next_date"`
}

// Repay 在同一个变更批次内扣减未偿本金及付款存款，余额归零时归档。
func Repay(tx *sql.Tx, uid int64, r Repayment) (ChangeSet, error) {
	c := ChangeSet{Kind: "repayment", Interest: r.Interest}
	total, ok := checkedAdd(r.Principal, r.Interest)
	if !ok || total > 1<<53-1 || r.Principal <= 0 || r.Interest < 0 || r.DepositID < 0 || r.DepositID == 0 && r.DepositVersion != 0 {
		return c, invalid("还款金额或付款来源无效")
	}
	debt, err := assetState(tx, uid, r.ID, false)
	if err != nil {
		return c, err
	}
	if debt.Category != "liability" || r.Principal > debt.Amount {
		return c, invalid("还款本金不能超过负债余额")
	}
	if debt.Version != r.Version {
		return c, accountConflict("负债已变化，请刷新")
	}
	if err = ValidateTerms("liability", r.NextDate, 0); err != nil {
		return c, err
	}
	c.Before = []AccountAsset{debt}
	if r.DepositID != 0 {
		cash, e := assetState(tx, uid, r.DepositID, false)
		if e != nil {
			return c, e
		}
		if cash.Version != r.DepositVersion {
			return c, accountConflict("付款存款已变化，请刷新")
		}
		if cash.Category != "deposit" || cash.Currency != debt.Currency || cash.Amount < total {
			return c, invalid("请选择余额充足的同币种存款")
		}
		c.Before = append(c.Before, cash)
	}
	for _, x := range c.Before {
		balance, due := x.Amount-total, x.DueDate
		if x.ID == debt.ID {
			balance, due = x.Amount-r.Principal, r.NextDate
		}
		if balance == 0 {
			_, err = ArchiveAsset(tx, uid, x.ID)
		} else {
			_, err = tx.Exec("UPDATE assets SET amount=?,due_date=? WHERE user_id=? AND id=?", balance, due, uid, x.ID)
			if err == nil {
				err = recordObservation(tx, x.Asset, "manual", balance)
			}
		}
		if err != nil {
			return c, err
		}
		after, e := assetState(tx, uid, x.ID, true)
		if e != nil {
			return c, e
		}
		c.After = append(c.After, after)
	}
	return finishChange(tx, uid, c)
}
