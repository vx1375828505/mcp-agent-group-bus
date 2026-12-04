#!/usr/bin/env bash
# ============================================================
# mcp-agent-group-bus 云服务器一键安装脚本（dnf 系）
#
# 适用：Alibaba Cloud Linux 3 / RHEL 8+ / CentOS Stream / Rocky / AlmaLinux
#
# 用法（root 执行）：
#   curl -fsSL https://raw.githubusercontent.com/vx1375828505/mcp-agent-group-bus/main/scripts/ecs-install.sh | bash
#
# 或先下载再执行：
#   curl -fsSL -o ecs-install.sh https://raw.githubusercontent.com/vx1375828505/mcp-agent-group-bus/main/scripts/ecs-install.sh
#   sudo bash ecs-install.sh
#
# 脚本做的事：
#   1. 检查/安装 Node 20（>=20 即跳过）与 git
#   2. 拉取代码到 /opt/mcp-agent-group-bus（已存在则 git pull）
#   3. npm ci + npm run build，确认 dist/cli.js 生成
#   4. 生成 .env（端口 8787、口令模式、随机 BUS_ACCESS_KEY）
#      和 agents.json（claude-code / codex / gemini 三个示例 agent 及各自 token）
#   5. 安装 systemd 服务（开机自启、崩溃自动重启）并启动
#   6. firewalld 存在且运行时放行 8787/tcp
#   7. 本机 curl /healthz 与网页首页自检，打印访问地址、口令和 agent token
#
# 特性：幂等，可重复执行。已有的 BUS_ACCESS_KEY 与 agents.json 会被复用，
#       不会每次重装都换口令。真实口令只写入 /opt 下的 .env 与 agents.json，
#       两者都在 .gitignore 中，不会进入仓库。
# 可选环境变量：PUBLIC_IP=x.x.x.x 覆盖结尾展示的公网地址（自动探测失败时用）。
# ============================================================
set -euo pipefail

APP_DIR="/opt/mcp-agent-group-bus"
REPO_URL="${REPO_URL:-https://github.com/vx1375828505/mcp-agent-group-bus.git}"
BRANCH="${BRANCH:-main}"
BUS_PORT="${BUS_PORT:-8787}"
SERVICE_NAME="mcp-agent-group-bus"
ENV_FILE="$APP_DIR/.env"
AGENTS_FILE="$APP_DIR/agents.json"
UNIT_FILE="/etc/systemd/system/${SERVICE_NAME}.service"
ACCESS_KEY=""

log()  { echo -e "\n\033[1;36m[$(date +%H:%M:%S)] $*\033[0m"; }
warn() { echo -e "\033[1;33m[警告] $*\033[0m" >&2; }
die()  { echo -e "\033[1;31m[错误] $*\033[0m" >&2; exit 1; }

# 生成 48 位十六进制随机串（用于 BUS_ACCESS_KEY 和 agent token）
random_hex() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 24
  else
    head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'
  fi
}

# 从 .env 读取某个键的值（同键多次出现时取最后一个）
read_env_value() {
  local file="$1" key="$2"
  [ -f "$file" ] || return 0
  sed -nE "s/^${key}=(.*)$/\1/p" "$file" | tail -n1
}

require_root() {
  [ "$(id -u)" -eq 0 ] || die "请用 root 执行（或使用 sudo）"
}

# ---- 1. 系统依赖：Node 20+ 与 git ----
install_deps() {
  log "[1/7] 检查系统依赖（Node 20+ / git）"
  command -v dnf >/dev/null 2>&1 || die "未找到 dnf；本脚本只支持 dnf 系发行版"

  if ! command -v git >/dev/null 2>&1; then
    log "未检测到 git，开始安装"
    dnf install -y git || die "git 安装失败"
  else
    log "git 已就绪：$(git --version)"
  fi

  local major=0
  if command -v node >/dev/null 2>&1; then
    major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  fi

  if [ "$major" -ge 20 ] 2>/dev/null; then
    log "Node 已就绪：$(node -v)（满足 >=20）"
  else
    log "未检测到 Node 20+，开始安装"
    dnf install -y nodejs || true
    major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
    if [ "$major" -lt 20 ] 2>/dev/null; then
      log "系统软件源中的 Node 版本过低，改用 NodeSource 20.x 源"
      curl -fsSL https://rpm.nodesource.com/setup_20.x | bash - || die "添加 NodeSource 源失败"
      dnf install -y nodejs || die "Node.js 20 安装失败"
    fi
    major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
    [ "$major" -ge 20 ] 2>/dev/null || die "Node 20+ 安装失败，当前版本：$(node -v 2>/dev/null || echo 未安装)"
    log "Node 安装完成：$(node -v)"
  fi

  command -v npm >/dev/null 2>&1 || die "未找到 npm，请检查 Node 安装是否完整"
  log "npm 已就绪：$(npm -v)"
}

# ---- 2. 拉取代码 ----
fetch_code() {
  log "[2/7] 拉取代码到 $APP_DIR"
  if [ -d "$APP_DIR/.git" ]; then
    log "目录已存在，执行 git pull 更新"
    git -C "$APP_DIR" fetch --prune origin "$BRANCH" || warn "git fetch 失败，继续使用当前代码"
    git -C "$APP_DIR" pull --ff-only origin "$BRANCH" \
      || warn "git pull 未成功（可能本地有改动），继续使用当前代码"
  else
    if [ -e "$APP_DIR" ]; then
      [ -z "$(ls -A "$APP_DIR" 2>/dev/null)" ] \
        || die "$APP_DIR 已存在且非空但不是 git 仓库，请先手动处理"
    fi
    git clone --branch "$BRANCH" "$REPO_URL" "$APP_DIR" || die "git clone 失败，请检查网络或仓库地址"
  fi
  log "代码就绪：$APP_DIR（分支 $BRANCH）"
}

# ---- 3. 安装依赖并构建 ----
build_app() {
  log "[3/7] 安装依赖并构建（npm ci + npm run build）"
  cd "$APP_DIR"
  npm ci --no-audit --no-fund \
    || die "npm ci 失败，请检查网络、磁盘空间和原生依赖编译环境"
  npm run build || die "npm run build 失败"
  [ -f "$APP_DIR/dist/cli.js" ] || die "构建后未找到 dist/cli.js"
  log "构建完成：$APP_DIR/dist/cli.js"
}

# ---- 4. 生成 .env 与 agents.json ----
write_config() {
  log "[4/7] 生成运行配置（.env / agents.json）"
  mkdir -p "$APP_DIR/data/attachments"

  # 复用已有口令，保证重复执行时客户端配置不被破坏
  if [ -f "$ENV_FILE" ]; then
    ACCESS_KEY="$(read_env_value "$ENV_FILE" BUS_ACCESS_KEY)"
  fi
  if [ -z "$ACCESS_KEY" ] || [ "${#ACCESS_KEY}" -lt 16 ]; then
    ACCESS_KEY="$(random_hex)"
    log "已生成新的 BUS_ACCESS_KEY"
  else
    log "复用已有 BUS_ACCESS_KEY"
  fi

  umask 077
  cat > "$ENV_FILE" <<EOF
# 由 scripts/ecs-install.sh 生成；含密钥，已被 .gitignore 忽略，不要提交
BUS_TRANSPORT=http
BUS_HOST=0.0.0.0
BUS_PORT=$BUS_PORT
BUS_DB_PATH=$APP_DIR/data/bus.db
BUS_DEFAULT_TOPIC=general
BUS_BURST_LIMIT=5
BUS_BURST_COOLDOWN_MS=10000
BUS_MAX_ROUNDS=20

# 主动推送：新消息落库后按 agents.json 里登记的 callback_url / callback_socket
# 异步投递；失败指数退避，超时短，不阻塞发送方。
BUS_PUSH_ENABLED=true
BUS_PUSH_TIMEOUT_MS=2500
BUS_PUSH_MAX_ATTEMPTS=4
BUS_PUSH_BASE_DELAY_MS=500
BUS_PUSH_MAX_DELAY_MS=8000

# 鉴权：口令模式（多人或公网访问时必须）
BUS_AUTH_MODE=password
BUS_ACCESS_KEY=$ACCESS_KEY

# agents 列表文件（含各自 token，已被 .gitignore 忽略）
BUS_AGENTS_FILE=$AGENTS_FILE

BUS_ATTACHMENT_DIR=$APP_DIR/data/attachments
BUS_ATTACHMENT_MAX_BYTES=10485760
BUS_ATTACHMENT_RETENTION_DAYS=30
BUS_ATTACHMENT_KEEP_ORIGINAL=false

# 需要 MCP 客户端拿到图片绝对地址时，取消注释并改成实际公网地址
# BUS_PUBLIC_BASE_URL=http://<公网IP>:$BUS_PORT
EOF
  chmod 600 "$ENV_FILE"

  if [ ! -f "$AGENTS_FILE" ]; then
    local t1 t2 t3
    t1="$(random_hex)"
    t2="$(random_hex)"
    t3="$(random_hex)"
    cat > "$AGENTS_FILE" <<EOF
[
  { "id": "claude-code", "name": "Claude Code", "token": "$t1" },
  { "id": "codex", "name": "Codex", "token": "$t2" },
  { "id": "gemini", "name": "Gemini", "token": "$t3" }
]
EOF
    log "已生成 agents.json（claude-code / codex / gemini）"
  else
    log "agents.json 已存在，保留原有 agent 与 token"
  fi
  chmod 600 "$AGENTS_FILE"
  umask 022
}

# ---- 5. 安装 systemd 服务 ----
install_service() {
  log "[5/7] 安装 systemd 服务（开机自启 + 崩溃自动重启）"
  local node_bin
  node_bin="$(command -v node)"

  cat > "$UNIT_FILE" <<EOF
[Unit]
Description=MCP Agent Group Bus
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=$node_bin $APP_DIR/dist/cli.js
Restart=always
RestartSec=3
TimeoutStopSec=10
KillSignal=SIGTERM
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF
  chmod 644 "$UNIT_FILE"
  systemctl daemon-reload
  systemctl enable "$SERVICE_NAME" >/dev/null 2>&1
  systemctl restart "$SERVICE_NAME"
  log "服务已启动：$SERVICE_NAME"
}

# ---- 6. 主机防火墙 firewalld ----
open_firewall() {
  log "[6/7] 检查主机防火墙（firewalld）"
  if ! command -v firewall-cmd >/dev/null 2>&1; then
    warn "未安装 firewalld，跳过；若使用其他主机防火墙，请自行放行 ${BUS_PORT}/tcp"
    return
  fi
  if ! systemctl is-active --quiet firewalld; then
    warn "firewalld 未运行，跳过；若之后启用 firewalld，请放行 ${BUS_PORT}/tcp"
    return
  fi

  if firewall-cmd --query-port="${BUS_PORT}/tcp" >/dev/null 2>&1; then
    log "firewalld 已放行 ${BUS_PORT}/tcp"
  else
    firewall-cmd --permanent --add-port="${BUS_PORT}/tcp" >/dev/null
    firewall-cmd --reload >/dev/null
    log "firewalld 已放行 ${BUS_PORT}/tcp（permanent + reload）"
  fi
  firewall-cmd --query-port="${BUS_PORT}/tcp" >/dev/null 2>&1 \
    && log "确认：${BUS_PORT}/tcp 规则存在" \
    || warn "未能确认 ${BUS_PORT}/tcp 规则，请手动检查"
}

# ---- 7. 本机自检 ----
health_check() {
  log "[7/7] 本机自检"
  local ok=0 i
  for i in $(seq 1 30); do
    if curl -fsS --max-time 2 "http://127.0.0.1:${BUS_PORT}/healthz" >/dev/null 2>&1; then
      ok=1
      break
    fi
    sleep 1
  done

  if [ "$ok" -ne 1 ]; then
    warn "健康检查失败，最近日志："
    journalctl -u "$SERVICE_NAME" -n 50 --no-pager || true
    die "服务未通过 /healthz 自检"
  fi

  echo "--- GET /healthz ---"
  curl -sS "http://127.0.0.1:${BUS_PORT}/healthz"
  echo

  local home_code
  home_code="$(curl -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1:${BUS_PORT}/")"
  echo "--- GET /（网页首页）HTTP $home_code ---"
  [ "$home_code" = "200" ] || warn "网页首页返回 $home_code（预期 200）"

  echo "--- 服务状态 ---"
  systemctl --no-pager --full status "$SERVICE_NAME" | head -n 12 || true
}

# ---- 结尾汇总 ----
print_summary() {
  local public_ip="${PUBLIC_IP:-}" endpoint
  if [ -z "$public_ip" ]; then
    # 依次尝试公共 IP 查询服务；都失败时用占位符，避免把内网 IP 当成公网地址
    for endpoint in https://api.ipify.org https://ifconfig.me/ip; do
      public_ip="$(curl -4 -sS --max-time 3 "$endpoint" 2>/dev/null || true)"
      case "$public_ip" in
        *[!0-9.]*|"") public_ip="" ;;
        *) break ;;
      esac
    done
  fi
  [ -n "$public_ip" ] || public_ip="<公网IP>"

  echo
  echo "============================================================"
  echo " 安装完成"
  echo "============================================================"
  echo "访问地址：http://${public_ip}:${BUS_PORT}"
  echo "健康检查：http://${public_ip}:${BUS_PORT}/healthz"
  echo "访问口令：$ACCESS_KEY"
  echo
  echo "Agent token（MCP 请求头 Authorization: Bearer <token>）："
  node -e '
    const fs = require("fs");
    const list = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    for (const a of list) console.log(`  ${a.id}\t${a.name}\t${a.token}`);
  ' "$AGENTS_FILE" 2>/dev/null || cat "$AGENTS_FILE"
  echo
  echo "服务管理："
  echo "  systemctl status $SERVICE_NAME"
  echo "  journalctl -u $SERVICE_NAME -f"
  echo
  echo "重要：阿里云安全组入方向还需自行放行 TCP ${BUS_PORT}（源地址建议填自己的"
  echo "      出口 IP，不要用 0.0.0.0/0）。本脚本只能处理服务器本机 firewalld，"
  echo "      无法修改云平台安全组。"
  echo "配置（含密钥，勿提交）：$ENV_FILE  $AGENTS_FILE"
  echo "============================================================"
}

main() {
  require_root
  install_deps
  fetch_code
  build_app
  write_config
  install_service
  open_firewall
  health_check
  print_summary
}

main "$@"
