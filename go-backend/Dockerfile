# 构建 Go 后端镜像，配置运行用户、数据目录和服务端口。

FROM golang:1.24-bookworm AS build
WORKDIR /src
COPY go.mod go.sum* ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=1 go build -trimpath -ldflags='-s -w' -o /assetstar ./cmd/server
RUN CGO_ENABLED=1 go build -trimpath -ldflags='-s -w' -o /assetstar-backup-status ./cmd/backup-status

FROM debian:bookworm-slim
RUN useradd --system --uid 10001 assetstar && mkdir -p /data && chown assetstar:assetstar /data
COPY --from=build /assetstar /usr/local/bin/assetstar
COPY --from=build /assetstar-backup-status /usr/local/bin/assetstar-backup-status
USER assetstar
ENV DATA_DIR=/data PORT=8080
EXPOSE 8080
VOLUME ["/data"]
ENTRYPOINT ["/usr/local/bin/assetstar"]
