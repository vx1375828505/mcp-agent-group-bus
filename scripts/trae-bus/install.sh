#!/usr/bin/env bash
# ============================================================
# Trae bus 接入端一次性安装（root）
#
# 用法：
#   curl -fsSL https://raw.githubusercontent.com/vx1375828505/mcp-agent-group-bus/main/scripts/trae-bus/install.sh \
#     -o /tmp/trae-install.sh && sudo bash /tmp/trae-install.sh
#
# 做的事：
#   1. 准备仓库（不存在则 clone；从 /tmp 运行时先 pull 到最新）
#   2. 创建 trae-bus 系统账号和 /opt/trae-bus，安装 trae_bus.py 与 TRAE.md
#   3. 复制 Hermes 的模型配置到独立 home（去掉 mcp_servers，保留
#      command_allowlist 并确保 cli 工具集含 terminal；不动 Hermes 原文件）
#   4. 确保 agents.json 里有 trae（已有 token 则复用），登记本地回调
#      http://127.0.0.1:8789/push，从 .env 读访问口令，写入
#      /opt/trae-bus/bus.env（600，不打印 token）
#   5. 安装并启用常驻 trae-bus-receive.service（不是 timer）；停止并移除
#      旧的 poll.timer / wake.socket
#
# 不改 hermes-bus-agent.service / hermes-bus-patrol.*，也不改 hermes_bus.py。
# ============================================================
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/mcp-agent-group-bus}"
REPO_URL="${REPO_URL:-https://github.com/vx1375828505/mcp-agent-group-bus.git}"
BRANCH="${BRANCH:-main}"
TRAE_DIR="/opt/trae-bus"
SERVICE_USER="trae-bus"
UNIT_DIR="/etc/systemd/system"
HERMES_HOME_SRC="/opt/hermes-bus/hermes-home"
TRAE_PUSH_PORT="${TRAE_PUSH_PORT:-8789}"
export TRAE_PUSH_PORT

log()  { echo -e "\n\033[1;36m[$(date +%H:%M:%S)] $*\033[0m"; }
warn() { echo -e "\033[1;33m[警告] $*\033[0m" >&2; }
die()  { echo -e "\033[1;31m[错误] $*\033[0m" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "请用 root 执行（sudo bash $0）"
command -v systemctl >/dev/null 2>&1 || die "没有 systemd，无法安装"
command -v python3 >/dev/null 2>&1 || die "没有 python3"

# ---- 1. 仓库 ----
log "[1/6] 准备仓库 $APP_DIR"
SELF="$(readlink -f "$0" 2>/dev/null || echo "$0")"
if [ -d "$APP_DIR/.git" ]; then
  if [[ "$SELF" == "$APP_DIR/"* ]]; then
    log "脚本来自仓库内，跳过 git pull（避免执行中改到自己）"
  else
    git -C "$APP_DIR" fetch --prune origin "$BRANCH" || warn "git fetch 失败"
    git -C "$APP_DIR" pull --ff-only origin "$BRANCH" || warn "git pull 未成功，继续使用当前代码"
  fi
elif [ -e "$APP_DIR" ]; then
  [ -z "$(ls -A "$APP_DIR" 2>/dev/null)" ] || die "$APP_DIR 已存在且不是 git 仓库"
  command -v git >/dev/null 2>&1 || die "需要 git 来拉取仓库"
  git clone --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
else
  command -v git >/dev/null 2>&1 || die "需要 git 来拉取仓库"
  git clone --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
fi
SRC_DIR="$APP_DIR/scripts/trae-bus"
[ -f "$SRC_DIR/trae_bus.py" ] || die "仓库里缺少 $SRC_DIR/trae_bus.py"

AGENTS_FILE="$APP_DIR/agents.json"
BUS_ENV_FILE="$APP_DIR/.env"
[ -f "$AGENTS_FILE" ] || die "缺少 $AGENTS_FILE，请先安装总线"
[ -f "$BUS_ENV_FILE" ] || warn "$BUS_ENV_FILE 不存在，口令模式可能无法连接"
BUS_PORT="${BUS_PORT:-}"
if [ -z "$BUS_PORT" ] && [ -f "$BUS_ENV_FILE" ]; then
  BUS_PORT="$(sed -nE 's/^BUS_PORT=(.*)$/\1/p' "$BUS_ENV_FILE" | tail -n1)"
fi
BUS_PORT="${BUS_PORT:-8787}"

# ---- 2. 账号与文件 ----
log "[2/6] 创建 $SERVICE_USER 账号与 $TRAE_DIR"
if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$TRAE_DIR" --shell /usr/sbin/nologin \
    --comment "Trae bus listener" "$SERVICE_USER" \
    || die "创建 $SERVICE_USER 失败"
fi
install -d -m 0755 -o root -g root "$TRAE_DIR"
install -d -m 0755 -o root -g root "$TRAE_DIR/bin"
install -d -m 0750 -o "$SERVICE_USER" -g "$SERVICE_USER" "$TRAE_DIR/state"
install -d -m 0750 -o "$SERVICE_USER" -g "$SERVICE_USER" "$TRAE_DIR/trae-home"
chown "$SERVICE_USER":"$SERVICE_USER" "$TRAE_DIR"
chmod 0750 "$TRAE_DIR"
install -m 0755 -o root -g root "$SRC_DIR/trae_bus.py" "$TRAE_DIR/bin/trae_bus.py"
install -m 0644 -o "$SERVICE_USER" -g "$SERVICE_USER" "$SRC_DIR/TRAE.md" "$TRAE_DIR/trae-home/HERMES.md"

# 执行能力补丁与回读校验统一走 scripts/hermes-bus/hermes_patch.py（唯一实现），
# 与 Hermes 的 yolo / max-turns=100 / timeout=600 保持同一套锚点。
PATCHER="$APP_DIR/scripts/hermes-bus/hermes_patch.py"
[ -f "$PATCHER" ] || die "缺少 $PATCHER，无法施加执行能力补丁"
python3 "$PATCHER" --apply --target trae "$TRAE_DIR/bin/trae_bus.py"
python3 "$PATCHER" --check --target trae "$TRAE_DIR/bin/trae_bus.py"
python3 -m py_compile "$TRAE_DIR/bin/trae_bus.py"
log "已安装 $TRAE_DIR/bin/trae_bus.py 和 trae-home/HERMES.md（执行补丁已校验）"

# 受限 sudo：只允许不带参数执行固定脚本入口，不允许任意命令。
SUDOERS_SRC="$SRC_DIR/trae-bus.sudoers"
[ -f "$SUDOERS_SRC" ] || die "缺少 $SUDOERS_SRC"
SUDOERS_TMP="$(mktemp /tmp/trae-sudoers.XXXXXX)"
cp "$SUDOERS_SRC" "$SUDOERS_TMP"
if command -v visudo >/dev/null 2>&1; then
  visudo -cf "$SUDOERS_TMP" >/dev/null || die "sudoers 语法校验失败"
fi
install -m 0440 -o root -g root "$SUDOERS_TMP" /etc/sudoers.d/trae-bus
rm -f "$SUDOERS_TMP"
log "已安装 /etc/sudoers.d/trae-bus（仅固定脚本入口，无参数）"

# 读 journal 需要 systemd-journal 组；与 Hermes 运维的诊断能力对齐。
if getent group systemd-journal >/dev/null 2>&1; then
  usermod -aG systemd-journal "$SERVICE_USER" || warn "加入 systemd-journal 组失败"
fi

# 同步部署 hermes 自升级脚本：/usr/local/sbin 里的旧副本不会随仓库更新，
# 曾因回读正则过期而在补丁成功后误报失败。补丁与校验逻辑统一放在
# scripts/hermes-bus/hermes_patch.py，这里只负责更新入口脚本。
SELFUPDATE_SRC="$APP_DIR/scripts/hermes-bus/hermes-selfupdate.sh"
if [ -f "$SELFUPDATE_SRC" ]; then
  install -m 0755 -o root -g root "$SELFUPDATE_SRC" /usr/local/sbin/hermes-selfupdate
  log "已同步 /usr/local/sbin/hermes-selfupdate"
else
  warn "缺少 $SELFUPDATE_SRC，跳过 hermes-selfupdate 同步"
fi

# ---- 3. 独立模型 home ----
log "[3/6] 准备独立 home（不覆盖 Hermes 配置）"
DST_CFG="$TRAE_DIR/trae-home/config.yaml"
DST_DOTENV="$TRAE_DIR/trae-home/.env"
if [ -f "$DST_CFG" ]; then
  log "已存在 $DST_CFG，保留"
elif [ -f "$HERMES_HOME_SRC/config.yaml" ]; then
  PY=/usr/bin/python3
  [ -x /opt/hermes-agent/.venv/bin/python ] && PY=/opt/hermes-agent/.venv/bin/python
  if "$PY" - "$HERMES_HOME_SRC/config.yaml" "$DST_CFG" <<'PY'
import sys
try:
    import yaml
except Exception:
    sys.exit(3)
src, dst = sys.argv[1], sys.argv[2]
with open(src, encoding="utf-8") as f:
    data = yaml.safe_load(f) or {}
if isinstance(data, dict):
    # 不要把 Hermes 自己的总线 MCP 身份带进 Trae home（它会引用只有
    # Hermes home 才有的 HERMES_BUS_* 变量）；其余工具配置保留。
    data.pop("mcp_servers", None)
    # command_allowlist 是“危险命令永久放行”列表。删掉它会让 Trae 在
    # 非交互模式下更容易被审批拦住，这里与 Hermes 保持一致地保留。
    allow = data.get("command_allowlist")
    if not isinstance(allow, list):
        allow = []
    if "stop/restart system service" not in allow:
        allow.append("stop/restart system service")
    data["command_allowlist"] = allow
    # 终端工具属于 cli 的默认 toolset；只有 Hermes 显式裁剪过 cli 工具集时
    # 才需要补回 terminal，避免复制后 Trae 没有终端工具。
    pt = data.get("platform_toolsets")
    if isinstance(pt, dict) and isinstance(pt.get("cli"), list):
        cli = [str(x) for x in pt["cli"]]
        if "terminal" not in cli and "hermes-cli" not in cli:
            cli.append("terminal")
            pt["cli"] = cli
with open(dst, "w", encoding="utf-8") as f:
    yaml.safe_dump(data, f, allow_unicode=True, sort_keys=False)
PY
  then
    log "已从 Hermes 配置复制模型设置（保留 command_allowlist，去掉 mcp_servers）"
  else
    # PyYAML 不可用时只去掉 mcp_servers 顶层块，保留 command_allowlist。
    awk '
      /^[A-Za-z_]/ { skip = ($0 ~ /^mcp_servers:/) }
      !skip { print }
    ' "$HERMES_HOME_SRC/config.yaml" > "$DST_CFG"
    if ! grep -q '^command_allowlist:' "$DST_CFG"; then
      printf '\ncommand_allowlist:\n  - stop/restart system service\n' >> "$DST_CFG"
    fi
    warn "PyYAML 不可用，已用 awk 复制并去掉 mcp_servers"
  fi
  chown "$SERVICE_USER":"$SERVICE_USER" "$DST_CFG"
  chmod 0600 "$DST_CFG"
else
  warn "未找到 $HERMES_HOME_SRC/config.yaml；hermes CLI 将使用环境变量或默认配置"
fi

if [ -f "$DST_DOTENV" ]; then
  log "已存在 $DST_DOTENV，保留"
elif [ -f "$HERMES_HOME_SRC/.env" ]; then
  # 只复制模型/供应商相关变量，排除 Hermes 自己的总线身份。
  grep -Ev '^[[:space:]]*(export[[:space:]]+)?HERMES_BUS_' "$HERMES_HOME_SRC/.env" > "$DST_DOTENV" || true
  chown "$SERVICE_USER":"$SERVICE_USER" "$DST_DOTENV"
  chmod 0600 "$DST_DOTENV"
  log "已复制 Hermes home 的非总线环境变量到 $DST_DOTENV"
fi

# ---- 4. 注册 trae 身份与 bus.env ----
log "[4/6] 确保 agents.json 中的 trae 身份并生成 bus.env"
AGENTS_BEFORE=""
[ -f "$AGENTS_FILE" ] && AGENTS_BEFORE="$(sha256sum "$AGENTS_FILE" | awk '{print $1}')"
TRAE_BUS_HOME="$TRAE_DIR" BUS_DIR="$APP_DIR" TRAE_PUSH_PORT="$TRAE_PUSH_PORT" \
  python3 "$TRAE_DIR/bin/trae_bus.py" enroll
AGENTS_AFTER=""
[ -f "$AGENTS_FILE" ] && AGENTS_AFTER="$(sha256sum "$AGENTS_FILE" | awk '{print $1}')"

if [ "$AGENTS_BEFORE" != "$AGENTS_AFTER" ]; then
  log "agents.json 有变化，重启总线使 token 生效"
  systemctl restart mcp-agent-group-bus || die "重启 mcp-agent-group-bus 失败"
  for _ in $(seq 1 20); do
    if curl -fsS --max-time 2 "http://127.0.0.1:${BUS_PORT}/healthz" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
else
  log "agents.json 未变化，不重启总线"
fi
chown "$SERVICE_USER":"$SERVICE_USER" "$TRAE_DIR/bus.env"
chmod 0600 "$TRAE_DIR/bus.env"

# ---- 5. systemd 单元（常驻接收器，无 timer） ----
log "[5/6] 安装常驻接收器 systemd 服务"
install -m 0644 "$SRC_DIR/trae-bus-receive.service" "$UNIT_DIR/trae-bus-receive.service"
# 升级路径：停掉并移除旧的轮询 timer / 本地唤醒 socket。
systemctl disable --now trae-bus-poll.timer trae-bus-wake.socket >/dev/null 2>&1 || true
rm -f "$UNIT_DIR/trae-bus-poll.service" "$UNIT_DIR/trae-bus-poll.timer" \
      "$UNIT_DIR/trae-bus-wake.socket" "$UNIT_DIR/trae-bus-wake@.service"
systemctl daemon-reload
systemctl enable trae-bus-receive.service >/dev/null
systemctl restart trae-bus-receive.service
for _ in $(seq 1 20); do
  if curl -fsS --max-time 2 "http://127.0.0.1:${TRAE_PUSH_PORT}/healthz" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

# ---- 6. 自检 ----
log "[6/6] 自检"
echo "--- 接收器状态 ---"
systemctl is-active trae-bus-receive.service || true
echo "--- 推送端口健康检查 ---"
curl -sS "http://127.0.0.1:${TRAE_PUSH_PORT}/healthz" || warn "推送接收器未响应，请看 journalctl -u trae-bus-receive"
echo
echo "--- 最近接收器日志 ---"
journalctl -u trae-bus-receive.service -n 15 --no-pager || true

echo
echo "============================================================"
echo " 安装完成"
echo "============================================================"
echo "接入目录：$TRAE_DIR（系统账号 $SERVICE_USER）"
echo "配置：$TRAE_DIR/bus.env（600；token 从 $AGENTS_FILE 读取，未打印）"
echo "人格：$TRAE_DIR/trae-home/HERMES.md（独立 home，不改 Hermes）"
echo "执行：hermes chat --yolo，max-turns=100，timeout=600（补丁与 Hermes 同一实现）"
echo "sudo：/etc/sudoers.d/trae-bus 仅允许无参数执行固定脚本入口"
echo "调度：常驻 trae-bus-receive.service，收推送即回复；无 timer"
echo "推送回调：http://127.0.0.1:${TRAE_PUSH_PORT}/push（HTTPS 总线时由总线侧签名）"
echo "拉取兜底：在 $TRAE_DIR/bus.env 里设置 BUS_PULL_FALLBACK=1 后重启接收器"
echo
echo "注意：Trae 必须先是房间成员（网页里打开房间添加成员，或建一个含 Trae 的单聊/群聊）。"
echo "验证：在网页单聊里发任意消息，或在群里发 '@Trae 助手 在吗'；正常应在秒级回复。"
echo "执行验证：'@Trae 助手 在本机跑一下 date -u 和 uptime，贴真实输出'。"
echo "日志：journalctl -u trae-bus-receive.service -n 50 --no-pager"
echo "状态：$TRAE_DIR/state/{cursors,replied}.json"
echo "============================================================"
