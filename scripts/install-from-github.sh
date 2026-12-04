#!/bin/sh
set -eu

# 从 GitHub 克隆、构建并全局安装。npm 的 GitHub 全局安装不会在 prepare 前
# 提供 devDependencies，所以不要用 `npm i -g github:...`，用这个脚本。
REPO="${1:-https://github.com/vx1375828505/mcp-agent-group-bus.git}"
TMP="${TMPDIR:-/tmp}/mcp-agent-group-bus-install.$$"

cleanup() {
  rm -rf "$TMP"
}
trap cleanup EXIT INT TERM

git clone --depth 1 "$REPO" "$TMP"
cd "$TMP"
npm ci --no-audit --no-fund
npm run build
TARBALL="$(npm pack --silent)"
npm install -g "$TARBALL"
mcp-agent-group-bus --version
