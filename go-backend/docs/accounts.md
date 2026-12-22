# 账户与资产核对

## 升级与历史

升级前停服，备份并校验整个 SQLite 数据目录，包含可能存在的 WAL 和 SHM。先在副本上启动新版，用相同的价格、汇率和情景核验总额、记录数与预测。首次打开时先校验原账本基础字段，随后将账户结构从 SQLite user_version 0 升至 1。账户迁移在事务内执行，未知的高版本会拒绝打开。再次打开检查附表，不重复生成归属。

五张附表为 accounts、asset_account_links、asset_observations、change_sets 和 account_daily_balances。每个变更批次的有序明细与前后值保存在同一个 JSON 字段中。既有资产无归属时自动进入编号 0 的待分配视图。普通账户编号为正数。调整归属结束旧关系，保留新的关系版本，不修改原资产编号、金额、份额或预测参数。

总额按单条资产折算人民币分并舍入，再按账户和币种相加。负债金额以正数保存，折算为人民币后以负值计入明细、账户余额和净资产；`total_cny` 表示资产减负债后的净资产，`assets_cny` 和 `liabilities_cny` 分别提供资产合计与负债金额大小。原币余额与人民币金额分别保存，账户原币余额同样按带符号净额保存。缺少汇率时标记不完整，不覆盖最后一份完整日快照。归属调整只更新当天账户快照。历史日期按上海时区划分，单日保留最后一次有效余额。原有总历史和证券日估值继续独立保存，不推断升级前的账户归属。

可选 MySQL 备份使用原有变更队列。旧目标须已确认为同一源，才会增加受支持的表。同步启用后核对备份状态及检查点。应用降级前保留所有新写入，切勿直接以旧快照覆盖现有账本。旧程序无法维护新表，降级期间应避免写入。

## 操作规则

- 余额由明细汇总，不能把账户总额再新增为资产。分配只更正归属，不代表转账。多个账户持有同一证券时各自保留一条持仓，不能自动拆分一条合并持仓。
- 新增、修改、归档和核对均通过用户级变更记录追踪。旧资产的确认时间未知。人工确认时间、证券行情日期和汇率日期独立显示。定时价格刷新不会改写持仓确认时间。
- 核对差异可暂存，原账面值继续参与总额。确认校正后更新账面金额，记为校正，不推断利息、收入或投资收益。负债核对仍以正数填写实际余额，提交后由服务器按负值计入净资产。股票、普通基金数量变更应通过原资产编辑路径与行情估值，固定资产和负债使用原有估值表单。
- 仅允许归档空账户。只可撤销最后一笔手动变更，不能连续撤销或撤销反向批次。反向操作保留历史变更及当时的观测记录镜像。金额或份额有后续修改时拒绝覆盖，单纯撤销归属不会回退行情。
- 没有新增外部同步、交易执行或凭据采集。现有行情和汇率服务照常运行。

## HTTP 接口

沿用会话和 Bearer 令牌权限。预览在写接口地址追加 `?dryRun=true`，返回预览后事务回滚，响应中的临时 ID 不能作为后续写入依据。提交使用相同正文，移除预览参数，并设置 `Idempotency-Key`。遇到冲突重新读取和预览。账户核对金额使用原币最小单位，原有资产创建和编辑接口仍接收主单位。

| 请求 | 行为 |
| --- | --- |
| GET /api/accounts | 返回 accounts、assets、assets_cny、liabilities_cny、total_cny（净资产）、complete 和 rate_date，归档账户供历史名称查询 |
| POST /api/accounts | 提交 name、kind 和可选的 institution。kind 为 bank、broker、wallet 或 other |
| PATCH /api/accounts/{id} | version 必填，可部分修改名称、类型、机构，或传 archive=true 归档空账户 |
| POST /api/assets | 原创建请求可附加 account_id，与创建资产共同提交 |
| GET /api/accounts/history?account_id=1 | 本人该账户最近 365 个有快照的日期，按日期倒序 |
| POST /api/asset-changes | 批量归属、暂存、核对或校正。每批 1 至 500 项，任一项失败整体回滚 |
| GET /api/asset-changes | 本人最新 30 个批次。传 before 为上一页末条编号继续 |
| POST /api/asset-changes/{id}/undo | 请求体为空对象，支持预览，按最新记录和当前版本检查依赖 |
| GET /api/export?datasets=accounts | 导出资产与账户映射，支持现有资产筛选，保留原资产 CSV 格式 |
| GET /api/export?datasets=account_list,account_daily_balances | 导出账户清单与账户每日余额，按用户隔离并支持日期过滤 |
| GET /api/backup | 下载当前用户完整业务备份 ZIP，保留账户、资产、负债和变更记录 |
| POST /api/backup/restore | 预览或事务恢复完整备份，账户与资产编号自动重映射 |

分配时从账户读取目标 version，从资产读取 id、version 和 link_id。未建立关系时 link_id 为 0。回到待分配后使用最新返回的 link_id。完整备份恢复在单事务内替换当前用户的业务数据，重新分配全局编号并重写变更记录载荷；认证、审计和公共缓存不受影响。详见 [CLI 接口文档](cli-api.md#完整备份与恢复)。

```json
{"kind":"assign","account_id":1,"account_version":1,"items":[{"id":9,"version":1,"link_id":0}]}
```

余额校正从最新资产读取 observation.id 作为 observation_id。将 kind 改为 pending 可仅暂存，将 kind 改为 confirm 并省略 amount 可确认原值。预览 impact 中的 delta 和 accounts 分别是净资产和各账户变化的人民币分值，complete 为 false 时不使用差额；负债余额仍提交正数，预览会体现为净资产减少。

```json
{"kind":"balance","items":[{"id":9,"version":1,"link_id":12,"observation_id":0,"amount":10468000}]}
```
