# 历史日线回填

服务启动时自动为 SQLite 的 `market_daily_prices` 增加可空列
`open_price`、`high_price`、`low_price`、`volume`。前三列和原始收盘价
`price` 口径一致。收益计算仍用 `return_price`。成交量保留来源单位，腾讯按手、Yahoo 按股。
场外基金、货币基金及上游缺失的值留空。

已有库可在停止服务并备份数据目录后，从 go-backend 目录执行以下命令。

```sh
DATA_DIR=/path/to/data go run ./cmd/backfill-bars
```

命令独占目录，只补已有交易日的空字段。按代码、日期、收盘价匹配。
腾讯按年提交，Yahoo 按证券提交。若网络异常、价格不一致或仍有缺失，命令会报告对应证券并以非零状态退出。
已完成部分会保留，可以重复执行。新增交易日由常规行情同步负责。
可选 MySQL 镜像仍沿用原有列结构，从该镜像恢复后可重新回填。
