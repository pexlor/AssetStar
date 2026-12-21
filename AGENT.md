# 项目协作规范

本规范适用于本项目中的开发与维护工作。

## 提交与合并

- 每完成一个需求，都必须进行一次 Git commit，不得将多个已完成的需求积攒到同一次提交。
- 提交前检查本次变更，并执行与需求相关的验证，确保需求已完成。
- 每个需求的提交都必须合并到 `main` 分支；合并完成后，该需求才算交付完成。
- 提交说明应清楚描述本次完成的需求。

## 中文注释

- 所有函数和结构体都必须包含中文注释。
- 函数注释应说明用途，并按需说明参数、返回值及关键行为。
- 结构体注释应说明用途，含义不直观的字段也应补充中文注释。
- 新增或修改函数、结构体时，必须同步补充或更新中文注释，确保注释与实现一致。


## 当前服务器部署

从 2026-12-11 起，生产服务运行在 `192.168.31.116` 的 Orange Pi（Ubuntu 22.04 / `aarch64`）。Go 原生进程同时提供静态页面和 API，监听 `3000`。局域网入口为 `https://www.pexlor.com/assetstar/`，同一 Nginx 容器在 `/guitar/` 提供电吉他练习站。

> 2026-12-22（北京时间）已完成生产迁移，版本为 `20261222-10c8979`。原入口 `/fulibu/` 通过 308 跳转至 `/assetstar/`。旧备份内部仍使用原始文件名。恢复时须先停服并备份当前数据，核对并转换数据库、WAL、SHM 和锁文件名称，避免覆盖迁移后记录。

| 项目 | 当前配置 |
|---|---|
| 服务管理 | `assetstar.service`（systemd，开机自启） |
| 运行身份 | `nobody:assetstar`（UID 65534 / GID 1001） |
| 版本入口 | `/opt/assetstar/current` |
| SQLite | `/opt/assetstar/data/assetstar.db`，包含可能存在的 WAL / SHM 文件 |
| 历史备份 | `/opt/assetstar/backups/` |
| 更名备份 | `/opt/assetstar-migration-20261222-10c8979/`，含停服快照 `data.tar.gz`、校验文件 `data.sha256`、旧服务单元和 Nginx 配置 |
| 换机备份 | `/opt/fulibu-migration-20261211-182338/`，包括停服快照 `data.tar.gz` 和发布及历史备份归档 `site.tar.gz` |

服务通过 `DATA_DIR=/opt/assetstar/data`、`STATIC_DIR=/opt/assetstar/current/static`、`PORT=3000`、`SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt` 和 `TZ=Asia/Shanghai` 配置。SQLite 为主库，当前未启用 MySQL 备份。

Nginx 由 `eguitar-omitrix-nginx` 容器运行，宿主机配置为 `/etc/eguitar-omitrix/nginx/default.conf`。域名站点沿用 `192.168.31.0/24` 访问限制。`/assetstar/` 转发至 Go 服务，根路径 `/assets/` 和 `/api/` 供其现有前端使用。OpenWrt `192.168.2.1` 的 dnsmasq 本地记录 `dhcp.pexlor_lan` 将 `www.pexlor.com` 解析到 `192.168.31.116`，客户端网关 DNS `192.168.31.1` 已验证返回相同结果。HTTPS 使用服务器 `/etc/eguitar-omitrix/nginx/tls/pexlor-lan-root.crt` 对应的局域网 CA。

更新 Nginx 时先备份配置，保留单文件挂载的 inode，再使用 `docker exec eguitar-omitrix-nginx nginx -t` 验证并执行 `docker exec eguitar-omitrix-nginx nginx -s reload`。配置前的备份位于 `/etc/eguitar-omitrix/nginx/backups/gateway-20261211/default.conf.before`。

发布时继续使用 `deploy/openwrt.Dockerfile` 生成静态 ARM64 包。校验上传包后提取到新版本目录。使用 `systemctl stop assetstar` 并确认进程退出，再完整备份 `data/`，校验后切换 `current`，使用 `systemctl start assetstar` 恢复服务。检查服务状态及开机自启、`/healthz`、首页和认证接口，必要时使用 `journalctl -u assetstar` 查看日志。

原版本 `20261007-093234-6773833`、全部数据库文件和 13 份历史备份均已迁入新服务器。迁移快照保存在上表所列的新机目录。今后迁移时须停服并备份当前生产账本，保留切换后写入的记录。

## 旧 OpenWrt 服务器（历史部署参考）

旧服务器 `192.168.2.1` 上的资产星图数据、历史备份、迁移归档、程序和服务配置已于 2026-12-11 移除。以下部署命令仅作为 OpenWrt 历史参考。

### 环境与目录

| 项目 | 当前配置 |
|---|---|
| SSH | `root@192.168.31.116`，使用 SSH 密钥或交互输入密码 |
| 系统 / 架构 | OpenWrt / `aarch64`，构建目标 `linux/arm64` |
| 页面及 API | `http://192.168.2.1:3000`，同一个 Go 进程提供 |
| 服务管理 | `/etc/init.d/assetstar`，OpenWrt `procd` |
| 运行身份 | 用户 `nobody`（UID 65534），进程组 `assetstar`（GID 1001） |
| 当前版本入口 | `/opt/assetstar/current`，指向版本目录的符号链接 |
| 版本目录 | `/opt/assetstar/releases/<release-id>/bin/` 与 `static/` |
| SQLite | `/opt/assetstar/data/assetstar.db`，包含可能存在的 WAL / SHM 文件 |
| 离线备份 | `/opt/assetstar/backups/<release-id>/data/` |

`procd` 启动命令为 `/opt/assetstar/current/bin/assetstar`，环境变量如下：

```text
DATA_DIR=/opt/assetstar/data
STATIC_DIR=/opt/assetstar/current/static
PORT=3000
SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt
```

- 保留现有 init 脚本、环境变量和运行身份，不要用 root 运行应用，也不要将进程组改成 `nogroup`。`assetstar` 组与现有 OpenClash 网络路由配置有关，改组可能造成外部行情和汇率请求失败。数据目录目前由 `nobody` 持有；目录所属组与进程运行组不是同一个概念。
- 当前未启用 MySQL 备份；以后若服务器已有 `MYSQL_DSN` 配置，部署时保留，不在日志、文档或提交中输出其值。
- 不将服务器密码、网页登录密码、Cookie 或 API 令牌写入仓库、脚本或命令行参数。不要重新初始化生产数据库，不要覆盖 `/opt/assetstar/data`。
- 页面、行情及日任务均由服务提供；日任务使用 `Asia/Shanghai`。保持现有开机自启和调度配置。

### 1. 验证并构建

先在仓库根目录完成本次变更所需的测试，提交并合并到 `main`，确认没有遗漏工作区改动。后端常用验证：

```sh
go -C go-backend test ./...
go -C go-backend vet ./...
# 修改并发、缓存或调度时还需运行：
go -C go-backend test -race ./...
```

使用已纳入版本控制的 `deploy/openwrt.Dockerfile` 构建发布包。它会运行前端测试与生产构建，并生成两个静态 ARM64 程序：`assetstar` 和 `assetstar-backup-status`。后端使用 CGO SQLite，不能简单改成 `CGO_ENABLED=0`；使用静态链接避免服务器缺少 glibc。

以下命令在本地仓库根目录执行。Docker 需支持 `linux/arm64`；不同架构的构建机可能需要 Docker 的仿真支持。示例使用 `shasum`（macOS），Linux 可改用 `sha256sum`。

```sh
set -e
ASSETSTAR_RELEASE_ID="$(TZ=Asia/Shanghai date +%Y%m%d-%H%M%S)-$(git rev-parse --short HEAD)"
ASSETSTAR_IMAGE="assetstar-openwrt:$ASSETSTAR_RELEASE_ID"
mkdir -p outputs
# 必须使用新的空目录：docker cp 到已有同名目录可能产生 bin/bin、static/static。
ASSETSTAR_STAGE="$(mktemp -d "$PWD/outputs/assetstar-release.XXXXXX")"
docker build --platform linux/arm64 -f deploy/openwrt.Dockerfile -t "$ASSETSTAR_IMAGE" .
ASSETSTAR_CONTAINER="$(docker create "$ASSETSTAR_IMAGE" /bin/assetstar)"
docker cp "$ASSETSTAR_CONTAINER:/bin" "$ASSETSTAR_STAGE/bin"
docker cp "$ASSETSTAR_CONTAINER:/static" "$ASSETSTAR_STAGE/static"
docker rm "$ASSETSTAR_CONTAINER"
ASSETSTAR_ARCHIVE="$ASSETSTAR_STAGE/$ASSETSTAR_RELEASE_ID.tgz"
# macOS 排除扩展属性，避免 OpenWrt tar 报 LIBARCHIVE.xattr 警告。
COPYFILE_DISABLE=1 tar --no-xattrs -czf "$ASSETSTAR_ARCHIVE" -C "$ASSETSTAR_STAGE" bin static
# Linux tar 不支持 --no-xattrs 时，去掉该选项即可。
ASSETSTAR_ARCHIVE_SHA="$(shasum -a 256 "$ASSETSTAR_ARCHIVE" | awk '{print $1}')"
ASSETSTAR_BINARY_SHA="$(shasum -a 256 "$ASSETSTAR_STAGE/bin/assetstar" | awk '{print $1}')"
```

`outputs/` 只放本地构建产物，不提交程序、数据库和发布压缩包。生成的 scratch Docker 镜像只用于提取文件，服务器直接运行其中的程序。

### 2. 完整上传，再校验和切换

以下命令延续上一步变量。在同一个本地 shell 中按顺序执行，必须等 `scp` 返回成功，才执行远端解包；不能在上传还在运行时启动解包。OpenWrt 的 scp 服务可能不支持 SFTP，因此使用 `scp -O`。

```sh
set -e
scp -O "$ASSETSTAR_ARCHIVE" "root@192.168.2.1:/opt/assetstar/$ASSETSTAR_RELEASE_ID.tgz"
ssh root@192.168.2.1 sh -s -- "$ASSETSTAR_RELEASE_ID" "$ASSETSTAR_ARCHIVE_SHA" "$ASSETSTAR_BINARY_SHA" <<'REMOTE'
set -eu
release_id="$1"
archive_sha="$2"
binary_sha="$3"
case "$release_id" in ''|*[!A-Za-z0-9._-]*) exit 1 ;; esac
base=/opt/assetstar
archive="$base/$release_id.tgz"
release="$base/releases/$release_id"
backup="$base/backups/$release_id"
previous="$(readlink "$base/current")"
test -n "$previous"
test -x "$previous/bin/assetstar"
test ! -e "$release"
test ! -e "$backup"
test "$(sha256sum "$archive" | cut -d ' ' -f 1)" = "$archive_sha"
mkdir -p "$release" "$backup"
tar -xzf "$archive" -C "$release"
chmod 755 "$release/bin/assetstar" "$release/bin/assetstar-backup-status"
test -s "$release/static/index.html"
test "$(sha256sum "$release/bin/assetstar" | cut -d ' ' -f 1)" = "$binary_sha"
printf '%s\n' "$previous" > "$backup/previous-release.txt"

/etc/init.d/assetstar stop
# procd 停服是异步的。SQLite WAL / SHM 仍在变化时不能直接 cp。
for stop_wait in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    if ! pidof assetstar >/dev/null; then break; fi
    sleep 1
done
if pidof assetstar >/dev/null; then
    /etc/init.d/assetstar start
    printf '%s\n' '进程未退出，停止部署，不复制数据库。' >&2
    exit 1
fi
if ! cp -a "$base/data" "$backup/data"; then
    /etc/init.d/assetstar start
    printf '%s\n' '备份失败，恢复原版本服务。' >&2
    exit 1
fi

# 链接切换失败时恢复当前入口的服务；发布目录与数据目录保持分离。
trap '/etc/init.d/assetstar start' EXIT
ln -s "$release" "$base/current.next"
mv -Tf "$base/current.next" "$base/current"
/etc/init.d/assetstar start
trap - EXIT
readlink "$base/current"
REMOTE
```

版本目录不要重复使用，也不要覆盖正在运行的版本。若存在上次失败留下的 `current.next`，先检查它的目标再处理，不能跳过备份直接切换。以上切换完成后仍需执行验收；不能仅凭 init 命令返回成功就宣布部署成功。

### 3. 验收

```sh
curl -fsS --max-time 10 http://192.168.2.1:3000/healthz
ssh root@192.168.2.1 'readlink /opt/assetstar/current; pidof assetstar; logread -e assetstar | tail -n 30'
```

- 若服务刚启动，短暂等待后重试健康检查；确认运行中的实际版本和进程 UID / GID。查看日志时勿输出密码或完整凭据。
- 用既有账号登录，确认 `/api/dashboard` 能返回资产、金额、份额和已缓存年化；必要时核对 `/api/market/cache-status` 的覆盖日期、错误和任务状态。不得把用户余额、认证信息打印到公开日志。
- 按变更验证页面流程；导出功能还需下载并解析 CSV / ZIP。不要只检查 HTML 能打开。
- 前端需刷新页面以载入新资源。已有缓存应跨服务重启保留；停服备份、旧发布目录和前一版本路径留作回滚依据。
- OpenWrt 通常没有 `rg`、`sqlite3`，远端查询使用已存在的工具，不依赖本机工具直接可用。

### 4. 回滚

先读取本次备份中的 `previous-release.txt`，确认要恢复的目录。以下命令在服务器上执行，将 `<release-id>` 替换为本次部署编号：

```sh
set -e
base=/opt/assetstar
previous="$(cat "$base/backups/<release-id>/previous-release.txt")"
test -x "$previous/bin/assetstar"
/etc/init.d/assetstar stop
for stop_wait in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    if ! pidof assetstar >/dev/null; then break; fi
    sleep 1
done
if pidof assetstar >/dev/null; then /etc/init.d/assetstar start; exit 1; fi
trap '/etc/init.d/assetstar start' EXIT
ln -s "$previous" "$base/current.rollback"
mv -Tf "$base/current.rollback" "$base/current"
/etc/init.d/assetstar start
trap - EXIT
```

仅切换程序和静态文件不会恢复数据库。若涉及与旧程序不兼容的数据迁移，先检查迁移及部署后的新写入，保存当前数据的一致性备份，再制定数据库恢复步骤；不要直接用旧备份覆盖当前账本，否则会丢失部署后的资产修改。回滚后重新验证健康检查、页面和认证接口。
