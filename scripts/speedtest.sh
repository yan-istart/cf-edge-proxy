#!/usr/bin/env bash
# 本地优选 IP 测速脚本。
#
# 作用：在你「当前所在的网络环境」里扫描 Cloudflare 的 IP 段，挑出延迟低、
# 速度快的 IP，并输出成可直接填进 PREFERRED_IPS 环境变量的格式。
#
# 原理：封装社区开源工具 XIU2/CloudflareSpeedTest，不自带任何节点。
# 优选结果会随时间、地域、运营商变化，建议定期重跑。
#
# 用法：
#   bash scripts/speedtest.sh            # 使用默认参数测速
#   PORT=2053 bash scripts/speedtest.sh  # 指定测速端口（需与 Worker TLS 端口一致）
#
# 依赖：bash、curl、tar。首次运行会自动下载对应平台的测速工具到 .cache/。

set -euo pipefail

CACHE_DIR="$(cd "$(dirname "$0")/.." && pwd)/.cache"
RESULT_CSV="$CACHE_DIR/result.csv"
PORT="${PORT:-443}"            # 测速端口，应与 Worker 对外 TLS 端口一致
TOP_N="${TOP_N:-10}"           # 输出前 N 个优选结果
VERSION="v2.3.4"               # CloudflareSpeedTest 版本

mkdir -p "$CACHE_DIR"

# 判别平台，拼出下载地址。
uname_s="$(uname -s)"
uname_m="$(uname -m)"
case "$uname_s" in
  Darwin) os="darwin" ;;
  Linux)  os="linux" ;;
  *) echo "不支持的系统：$uname_s（请在 Linux/macOS 上运行，或手动使用 CloudflareSpeedTest）"; exit 1 ;;
esac
case "$uname_m" in
  x86_64|amd64) arch="amd64" ;;
  arm64|aarch64) arch="arm64" ;;
  *) echo "不支持的架构：$uname_m"; exit 1 ;;
esac

BIN="$CACHE_DIR/cfst"
if [ ! -x "$BIN" ]; then
  tarball="CloudflareST_${os}_${arch}.tar.gz"
  url="https://github.com/XIU2/CloudflareSpeedTest/releases/download/${VERSION}/${tarball}"
  echo "下载测速工具：$url"
  curl -L --fail -o "$CACHE_DIR/$tarball" "$url"
  tar -xzf "$CACHE_DIR/$tarball" -C "$CACHE_DIR"
  mv "$CACHE_DIR/CloudflareST" "$BIN"
  chmod +x "$BIN"
fi

echo "开始测速（端口 $PORT）……这一步可能需要几分钟。"
# -tp 测速端口；-o 结果 CSV；-dd 跳过下载测速只测延迟（更快，去掉即含下载测速）。
"$BIN" -tp "$PORT" -o "$RESULT_CSV"

echo
echo "===== 可直接填入 PREFERRED_IPS 的前 $TOP_N 个优选 IP ====="
# CSV 列：IP 地址,已发送,已接收,丢包率,平均延迟,下载速度
tail -n +2 "$RESULT_CSV" | head -n "$TOP_N" | awk -F, -v p="$PORT" '{
  printf "%s:%s#%sms\n", $1, p, $5
}'
echo "========================================================"
echo
echo "用法：复制上面的行（逗号连接）设置到 Worker："
echo '  wrangler secret put PREFERRED_IPS   # 或在 wrangler.jsonc 的 vars 里填写'
