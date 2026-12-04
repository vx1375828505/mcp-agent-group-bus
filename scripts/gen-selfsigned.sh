#!/usr/bin/env bash
# 生成自签 TLS 证书，供「公网 IP + 自定义端口」阶段使用。
# 用法：
#   ./scripts/gen-selfsigned.sh <公网IP或域名> [输出目录]
# 例：
#   ./scripts/gen-selfsigned.sh 203.0.113.10 ./certs
#   ./scripts/gen-selfsigned.sh bus.example.com ./certs
#
# 注意：SAN 必须与客户端实际使用的地址完全一致；用 IP 访问就要用 IP 生成。
set -euo pipefail

HOST="${1:-}"
OUT_DIR="${2:-./certs}"

if [[ -z "$HOST" ]]; then
  echo "用法: $0 <公网IP或域名> [输出目录]" >&2
  exit 1
fi

if [[ "$HOST" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; then
  SAN="IP:$HOST"
else
  SAN="DNS:$HOST"
fi

mkdir -p "$OUT_DIR"

openssl req -x509 -newkey rsa:2048 -sha256 -nodes \
  -keyout "$OUT_DIR/key.pem" \
  -out "$OUT_DIR/cert.pem" \
  -days 825 \
  -subj "/CN=$HOST" \
  -addext "subjectAltName=$SAN" \
  -addext "keyUsage=digitalSignature,keyEncipherment" \
  -addext "extendedKeyUsage=serverAuth"

chmod 600 "$OUT_DIR/key.pem"
chmod 644 "$OUT_DIR/cert.pem"

echo "已生成："
echo "  证书 $OUT_DIR/cert.pem"
echo "  私钥 $OUT_DIR/key.pem（600，不要提交）"
echo "SAN: $SAN"
echo
echo "在 .env 中启用："
echo "  BUS_TLS_CERT=/app/certs/cert.pem"
echo "  BUS_TLS_KEY=/app/certs/key.pem"
