# 从项目根目录构建 Go 后端镜像，并使用普通用户运行服务。

FROM golang:1.24-bookworm AS build
WORKDIR /src
COPY go-backend/go.mod go-backend/go.sum* ./
RUN go mod download
COPY go-backend/ .
RUN CGO_ENABLED=1 go build -trimpath -ldflags='-s -w' -o /assetstar ./cmd/server
RUN CGO_ENABLED=1 go build -trimpath -ldflags='-s -w' -o /assetstar-backup-status ./cmd/backup-status

FROM debian:bookworm-slim
RUN useradd --system --uid 10001 assetstar && mkdir -p /data && chown assetstar:assetstar /data
COPY --from=build /assetstar /usr/local/bin/assetstar
COPY --from=build /assetstar-backup-status /usr/local/bin/assetstar-backup-status
USER assetstar
ENV DATA_DIR=/data PORT=8080
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/assetstar"]
