#!/usr/bin/env bash
# ============================================================
# Generic bus member adapter — one-time install (root)
#
# Usage:
#   sudo bash scripts/bus-member/install.sh claude
#   sudo bash scripts/bus-member/install.sh --config /path/to/codex.json
#   sudo bash scripts/bus-member/install.sh --config hermes.json --port 8793
#
# What it does:
#   1. validates the JSON config and creates a dedicated system account
#   2. installs bus_member.py under /opt/bus-member/<id>/bin
#   3. registers the agent (token + callback_url) in agents.json, writes
#      member.env (600), and restarts the bus only when agents.json changed
#   4. installs and starts bus-member-<id>.service with CPU/memory limits
#
# Run it once per member; each config has its own id and push port, so
# several members can run side by side on the same host.
# ============================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
SRC="$SCRIPT_DIR/bus_member.py"
SERVICE_TEMPLATE="$SCRIPT_DIR/bus-member.service.in"

APP_DIR="${APP_DIR:-/opt/mcp-agent-group-bus}"
INSTALL_ROOT="${INSTALL_ROOT:-/opt/bus-member}"
UNIT_DIR="${UNIT_DIR:-/etc/systemd/system}"
BUS_SERVICE="${BUS_SERVICE:-mcp-agent-group-bus}"
BUS_PORT="${BUS_PORT:-}"
CPU_QUOTA="${CPU_QUOTA:-50%}"
MEMORY_HIGH="${MEMORY_HIGH:-512M}"
MEMORY_MAX="${MEMORY_MAX:-768M}"
NO_RESTART="${NO_RESTART:-0}"

CONFIG=""
PORT_OVERRIDE=""

log()  { echo -e "\n\033[1;36m[$(date +%H:%M:%S)] $*\033[0m"; }
warn() { echo -e "\033[1;33m[警告] $*\033[0m" >&2; }
die()  { echo -e "\033[1;31m[错误] $*\033[0m" >&2; exit 1; }

usage() {
  awk 'NR > 1 { if ($0 ~ /^#/) { sub(/^# ?/, ""); print } else { exit } }' "$0"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --config) CONFIG="${2:-}"; shift 2 ;;
    --port) PORT_OVERRIDE="${2:-}"; shift 2 ;;
    --app-dir) APP_DIR="${2:-}"; shift 2 ;;
    --no-restart) NO_RESTART=1; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) die "未知参数：$1（用 --help 查看用法）" ;;
    *) CONFIG="$1"; shift ;;
  esac
done

[ "$(id -u)" -eq 0 ] || die "请用 root 执行（sudo bash $0）"
command -v systemctl >/dev/null 2>&1 || die "没有 systemd，无法安装"
command -v python3 >/dev/null 2>&1 || die "没有 python3"
[ -f "$SRC" ] || die "缺少 $SRC"
[ -f "$SERVICE_TEMPLATE" ] || die "缺少 $SERVICE_TEMPLATE"

if [ -z "$CONFIG" ]; then
  CONFIG="claude"
fi
if [ ! -f "$CONFIG" ]; then
  if [[ "$CONFIG" != */* && "$CONFIG" != *.json ]]; then
    CANDIDATE="$SCRIPT_DIR/examples/$CONFIG.json"
    [ -f "$CANDIDATE" ] || die "找不到配置：$CONFIG（示例目录：$SCRIPT_DIR/examples）"
    CONFIG="$CANDIDATE"
  else
    die "找不到配置：$CONFIG"
  fi
fi
CONFIG="$(readlink -f "$CONFIG")"

# ---- 1. Validate config and read id/port --------------------------------
log "[1/6] 校验配置 $CONFIG"
SUMMARY="$(BUS_MEMBER_CONFIG="$CONFIG" BUS_MEMBER_HOME="$INSTALL_ROOT/_validate" \
  python3 "$SRC" check --config "$CONFIG")" || die "配置校验失败"
ID="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["id"])' "$SUMMARY")"
NAME="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["name"])' "$SUMMARY")"
PORT="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["push"]["port"])' "$SUMMARY")"
[ -n "$ID" ] || die "配置缺少 id"
if [ -n "$PORT_OVERRIDE" ]; then
  PORT="$PORT_OVERRIDE"
fi
case "$PORT" in
  ''|*[!0-9]*) die "端口必须是整数：$PORT" ;;
esac
if [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then
  die "端口超出范围：$PORT"
fi

DIR="$INSTALL_ROOT/$ID"
USER_NAME="$(python3 - "$ID" <<'PY'
import hashlib, sys
value = "bus-" + sys.argv[1]
if len(value) > 32:
    value = "busm-" + hashlib.sha1(sys.argv[1].encode("utf-8")).hexdigest()[:8]
print(value)
PY
)"
AGENTS_FILE="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["bus"]["agents_file"])' "$SUMMARY")"
[ -f "$AGENTS_FILE" ] || die "缺少 $AGENTS_FILE，请先安装总线"
if [ -z "$BUS_PORT" ] && [ -f "$APP_DIR/.env" ]; then
  BUS_PORT="$(sed -nE 's/^BUS_PORT=(.*)$/\1/p' "$APP_DIR/.env" | tail -n1)"
fi
BUS_PORT="${BUS_PORT:-8787}"
echo "成员：$ID（$NAME）  用户：$USER_NAME  目录：$DIR  端口：$PORT"

# ---- 2. Account and directories ----------------------------------------
log "[2/6] 创建 $USER_NAME 账号与 $DIR"
if ! id -u "$USER_NAME" >/dev/null 2>&1; then
  NOLOGIN=/usr/sbin/nologin
  [ -x "$NOLOGIN" ] || NOLOGIN=/bin/false
  useradd --system --home-dir "$DIR" --shell "$NOLOGIN" \
    --comment "Bus member adapter ($ID)" "$USER_NAME" \
    || die "创建 $USER_NAME 失败"
else
  echo "账号 $USER_NAME 已存在，复用"
fi
install -d -m 0755 -o root -g root "$INSTALL_ROOT"
install -d -m 0750 -o root -g "$USER_NAME" "$DIR"
install -d -m 0755 -o root -g root "$DIR/bin"
install -d -m 0750 -o "$USER_NAME" -g "$USER_NAME" "$DIR/state"
install -d -m 0750 -o "$USER_NAME" -g "$USER_NAME" "$DIR/home"
install -m 0755 -o root -g root "$SRC" "$DIR/bin/bus_member.py"

# Install the config with an optional port override. Keep the source file
# untouched; callback_url follows the port only when it is still the default.
python3 - "$CONFIG" "$DIR/member.json" "$PORT_OVERRIDE" "$PORT" <<'PY'
import json, sys
src, dst, override, port = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
with open(src, encoding="utf-8") as handle:
    data = json.load(handle)
push = data.setdefault("push", {})
if override:
    old = int(push.get("port") or 0)
    push["port"] = port
    url = str(push.get("callback_url") or "")
    if not url or url == "http://127.0.0.1:%d%s" % (old, push.get("path") or "/push"):
        push["callback_url"] = "http://127.0.0.1:%d%s" % (port, push.get("path") or "/push")
with open(dst, "w", encoding="utf-8") as handle:
    json.dump(data, handle, ensure_ascii=False, indent=2)
    handle.write("\n")
PY
chown root:"$USER_NAME" "$DIR/member.json"
chmod 0640 "$DIR/member.json"
BUS_MEMBER_HOME="$DIR" python3 "$DIR/bin/bus_member.py" check --config "$DIR/member.json" >/dev/null \
  || die "安装后的配置校验失败"
echo "已安装 $DIR/bin/bus_member.py 和 $DIR/member.json"

# ---- 3. Register agent + member.env ------------------------------------
log "[3/6] 注册 $ID 身份与回调 $PORT"
AGENTS_BEFORE="$(sha256sum "$AGENTS_FILE" | awk '{print $1}')"
BUS_MEMBER_HOME="$DIR" python3 "$DIR/bin/bus_member.py" enroll --config "$DIR/member.json" \
  || die "enroll 失败"
[ -f "$DIR/member.env" ] || die "enroll 没有生成 $DIR/member.env"
chown "$USER_NAME":"$USER_NAME" "$DIR/member.env"
chmod 0600 "$DIR/member.env"
AGENTS_AFTER="$(sha256sum "$AGENTS_FILE" | awk '{print $1}')"
if [ "$AGENTS_BEFORE" != "$AGENTS_AFTER" ]; then
  if [ "$NO_RESTART" = "1" ]; then
    warn "agents.json 有变化，但指定了 --no-restart；请手动重启 $BUS_SERVICE"
  else
    log "agents.json 有变化，重启 $BUS_SERVICE 使 token 生效"
    systemctl restart "$BUS_SERVICE" || die "重启 $BUS_SERVICE 失败"
    if command -v curl >/dev/null 2>&1; then
      for _ in $(seq 1 20); do
        if curl -fsS --max-time 2 "http://127.0.0.1:$BUS_PORT/healthz" >/dev/null 2>&1; then
          break
        fi
        sleep 1
      done
    fi
  fi
else
  echo "agents.json 未变化，不重启总线"
fi

# ---- 4. systemd unit ---------------------------------------------------
log "[4/6] 安装 bus-member-$ID.service"
UNIT_PATH="$UNIT_DIR/bus-member-$ID.service"
sed \
  -e "s|@ID@|$ID|g" \
  -e "s|@USER@|$USER_NAME|g" \
  -e "s|@DIR@|$DIR|g" \
  -e "s|@CPU_QUOTA@|$CPU_QUOTA|g" \
  -e "s|@MEMORY_HIGH@|$MEMORY_HIGH|g" \
  -e "s|@MEMORY_MAX@|$MEMORY_MAX|g" \
  "$SERVICE_TEMPLATE" > "$UNIT_PATH"
chmod 0644 "$UNIT_PATH"
systemctl daemon-reload
systemctl enable "bus-member-$ID.service" >/dev/null
systemctl restart "bus-member-$ID.service"

# ---- 5. Wait for the receiver ------------------------------------------
log "[5/6] 等待接收器健康检查"
HEALTH="http://127.0.0.1:$PORT/healthz"
READY=0
for _ in $(seq 1 20); do
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --max-time 2 "$HEALTH" >/dev/null 2>&1 && { READY=1; break; }
  else
    python3 - "$HEALTH" <<'PY' >/dev/null 2>&1 && { READY=1; break; }
import sys, urllib.request
urllib.request.urlopen(sys.argv[1], timeout=2).read()
PY
  fi
  sleep 1
done
if [ "$READY" != "1" ]; then
  warn "接收器尚未响应 $HEALTH"
fi

# ---- 6. Summary --------------------------------------------------------
log "[6/6] 自检"
echo "--- 服务状态 ---"
systemctl is-active "bus-member-$ID.service" || true
echo "--- 最近日志 ---"
journalctl -u "bus-member-$ID.service" -n 15 --no-pager || true

echo
echo "============================================================"
echo " 安装完成：$NAME（$ID）"
echo "============================================================"
echo "成员目录：$DIR（系统账号 $USER_NAME）"
echo "配置：$DIR/member.json"
echo "环境：$DIR/member.env（600；token 不打印）"
echo "服务：bus-member-$ID.service（常驻，CPUQuota=$CPU_QUOTA，MemoryMax=$MEMORY_MAX）"
echo "推送回调：http://127.0.0.1:$PORT/push"
echo "健康检查：$HEALTH"
echo "日志：journalctl -u bus-member-$ID.service -n 50 --no-pager"
echo
echo "注意：该 agent 必须先是房间成员（网页里添加成员，或建一个含它的单聊/群聊）。"
echo "群聊只回人类且被 @ 点名的消息；单聊回对方。验证：在网页发一条消息。"
echo "多个成员：各自使用不同的 id 和 push.port 重复执行本脚本即可并行运行。"
echo "============================================================"
