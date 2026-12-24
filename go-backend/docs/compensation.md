# 收入到账与退休预测

年终奖与期权作为收入计划保存，不会修改当前资产余额或资产历史。预测的业务日期为 Asia/Shanghai；截至当日的已到账收入应由当前资产余额体现，未来计划只计入次日起的到账事件。

## 年终奖

在薪资设置中维护一套每年重复的年终奖规则。固定金额使用 `mode: "fixed"`，`annualBonus` 输入税前元，响应 `annual_bonus` 为分。月薪倍数使用 `mode: "months"`，按奖金所属年 12 月生效的月薪计算。停发用 `mode: "off"`。

以下示例为每年 3 个月月薪，当年 12 月发 60%，次年 2 月发 40%。

```json
{
  "version": 0,
  "monthlySalary": 20000,
  "annualBonus": 0,
  "bonusSettings": {
    "mode": "months",
    "months": 3,
    "workStartDate": "2026-07-01",
    "fullYear": false,
    "parts": [
      {"yearOffset": 0, "payMonth": 12, "payDay": 20, "share": 6000},
      {"yearOffset": 1, "payMonth": 2, "payDay": 15, "share": 4000}
    ]
  }
}
```

发放时间按先后排列，1 至 36 期，比例合计 10000。平年 2 月 29 日按 28 日处理。默认按起算日（含）至年末的在职天数折算，`fullYear: true` 取消折算。起算日前的分期不发放。全年预计到手按税前的 90% 计算，各期按累计比例取整到分。

旧单次发放规则及年度安排可直接读取。保存统一规则时，已有到账或未发放记录的所属年沿用原安排，其余年度使用新规则。在到账时填写实际金额不会修改规则。

年度开关单独提交到 `PATCH /api/income`，例如 `{"version":3,"bonusYear":{"year":2026,"enabled":false}}`。默认发放，停发年度保存在 `income.excludedYears`。关闭后跳过该所属年的全部分期，包括次年发放的部分。修改统一规则会保留这些开关。重新开启按最新统一规则计算。已有到账或未发放记录的所属年不可切换。

## 期权

`options` 是完整授予列表，提交 `[]` 可移除全部期权计划。每份含名称、币种、授予总数量、每份行权价、每份预估股价、税率百分数及归属批次：

```json
{
  "options": [{
    "name": "2026 年授予",
    "currency": "USD",
    "quantity": 1000,
    "strikePrice": 10,
    "marketPrice": 30,
    "taxRate": 20,
    "batches": [
      { "vestDate": "2027-01-01", "quantity": 250, "cashMode": "immediate", "cashDate": "" },
      { "vestDate": "2028-01-01", "quantity": 250, "cashMode": "date", "cashDate": "2028-04-15" },
      { "vestDate": "2029-01-01", "quantity": 250, "cashMode": "hold", "cashDate": "" }
    ]
  }]
}
```

数量可为小数；`strikePrice` 和 `marketPrice` 在请求及响应中均使用所选币种的主单位（元、美元等），区别于其他收入响应的整数分。每批预计净额为数量 × max（预估股价 − 行权价，0）×（1 − 税率 / 100），四舍五入到分。

`immediate` 在归属日到账；`date` 在指定日到账且不能早于归属日；`hold` 不计入现金预测。未安排的授予数量保留但不计收入；归属批次数量合计不得超过授予总数量。未达价内时按净收益为零处理，价格及税率为用户提供的情景假设。

网页可按年、季度或月生成明细，首期支持集中归属，其余数量均分到后续各期；月末日期在短月份取该月最后一天。生成会替换当前这一份授予的明细，可继续手动调整。

## 接口与预测

收入接口使用 `GET /api/income` 和 `PATCH /api/income`，请求字段包含 `bonusSettings`、`options`。PATCH 未提供字段保持原值。网页与 Bearer 写请求统一使用 version、Idempotency-Key 和 dryRun 契约。

响应 `income` 新增 `bonus_settings`、`options`、`forecast_as_of` 和未来 100 年的 `cashflows`。cashflow 的 `amount` 是所选币种整数分，`date` 为到账日期，`kind` 为 bonus 或 option，奖金事件另含 `earning_year`、`work_ratio`。

退休计算每月最后一天计入预计储蓄，奖金和期权在各自到账日计入，新增资金从到账后参与复利。返回 `projected_date`（达成日期）及 `projected_years`；100 年内未达成时年份为 null。现金流币种缺少汇率时不输出不完整的退休日期，而返回 `missing_currencies`。资产曲线同样按到账日期计入资金，外币按当前汇率不变估算。

保存收入计划后网页重新获取退休预测。预测不会自动将实际已发奖金或已变现期权新增成资产，需在资产余额中维护实际资金。

## 验证

```sh
# go-backend 目录
 go test ./...
# frontend 目录，Node 22.6+，测试无需第三方测试框架
 npm test
 npm run build
```
