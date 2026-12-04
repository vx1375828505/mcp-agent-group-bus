#!/usr/bin/env bash
# Hermes 桥接脚本自升级（固定内容，不接受参数）。
#
# 安装位置：/usr/local/sbin/hermes-selfupdate（root:root 0755）
# hermes-bus 账号的调用方式：
#   sudo -n /usr/local/sbin/hermes-selfupdate
# 对应 sudoers（必须带空参数 ""，否则会放行任意参数）：
#   hermes-bus ALL=(root) NOPASSWD: /usr/local/sbin/hermes-selfupdate ""
#
# 流程：
#   1. 从总线仓库检出目录读取 scripts/hermes-bus/hermes_bus.py，安装到
#      /opt/hermes-bus/bin/hermes_bus.py（root:root 0755）；
#   2. 用同目录的 hermes_patch.py 幂等施加 5 处运维补丁并回读校验
#      （锚点、替换文本和校验只有这一份实现）；
#   3. python3 -m py_compile 校验；
#   4. 确保 agents.json 中存在 trae 身份（已有 token 则复用）并重启总线；
#   5. 打印 trae token 与 BUS_ACCESS_KEY；
#   6. 通过 systemd 定时器在 20 秒后重启 hermes-bus-agent.service。
#      直接同步重启会杀掉本脚本以及正在生成回复的 Hermes 子进程，
#      导致本次单聊回复丢失，所以这里延后重启。
set -euo pipefail

export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
umask 077

if [ "$(id -u)" -ne 0 ]; then
    echo "ERROR: 需要 root 权限（请用 sudo）" >&2
    exit 1
fi
if [ "$#" -ne 0 ]; then
    echo "ERROR: 该脚本不接受任何参数" >&2
    exit 2
fi

# 部署锁：同一时间只允许一个自升级进程。
exec 9>/run/hermes-selfupdate.lock
if ! flock -n 9; then
    echo "ERROR: 另一个 hermes-selfupdate 正在运行" >&2
    exit 1
fi

BUS_DIR=/opt/mcp-agent-group-bus
BUS_ENV_FILE=$BUS_DIR/.env
AGENTS=$BUS_DIR/agents.json
DST_DIR=/opt/hermes-bus/bin
DST=$DST_DIR/hermes_bus.py

# 只在固定候选路径里找仓库源文件，不接受外部输入。
SRC=
for p in \
    "$BUS_DIR/scripts/hermes-bus/hermes_bus.py" \
    "/srv/mcp-agent-group-bus/scripts/hermes-bus/hermes_bus.py" \
    "/root/mcp-agent-group-bus/scripts/hermes-bus/hermes_bus.py"
do
    if [ -f "$p" ]; then
        SRC=$p
        break
    fi
done
if [ -z "$SRC" ]; then
    SRC=$(find /opt /srv /root /home -maxdepth 6 -type f \
        -path '*/scripts/hermes-bus/hermes_bus.py' 2>/dev/null | head -n 1 || true)
fi
if [ -z "$SRC" ]; then
    echo "ERROR: 未找到仓库中的 scripts/hermes-bus/hermes_bus.py" >&2
    exit 1
fi

WORK=$(mktemp -d /tmp/hermes-selfupdate.XXXXXX)
trap 'rm -rf "$WORK"' EXIT
TMP=$WORK/hermes_bus.py
install -o root -g root -m 0644 "$SRC" "$TMP"

# 5 处补丁与回读校验统一交给仓库里的 hermes_patch.py：锚点、替换文本和
# 读回规则只保留一份，避免和 install.sh / 测试各写一套后逐渐失配。
PATCHER="$(dirname "$SRC")/hermes_patch.py"
if [ ! -f "$PATCHER" ]; then
    echo "ERROR: 未找到补丁脚本 $PATCHER" >&2
    exit 1
fi
python3 "$PATCHER" --apply "$TMP"

/usr/bin/python3 -m py_compile "$TMP"
if [ -L "$DST_DIR" ] || [ -L "$DST" ]; then
    echo "ERROR: 目标路径是符号链接，拒绝安装" >&2
    exit 1
fi
mkdir -p "$DST_DIR"
install -o root -g root -m 0755 "$TMP" "$DST"
if [ ! -f "$DST" ] || [ -L "$DST" ]; then
    echo "ERROR: 安装后目标文件异常" >&2
    exit 1
fi

# 同步常驻接收器单元（receive 模式，无 timer）。旧版本是 serve 长轮询，
# 单元文件内容变了必须一起刷新，否则升级后仍按旧 ExecStart 启动。
AGENT_UNIT_SRC="$(dirname "$SRC")/hermes-bus-agent.service"
if [ -f "$AGENT_UNIT_SRC" ]; then
    install -o root -g root -m 0644 "$AGENT_UNIT_SRC" /etc/systemd/system/hermes-bus-agent.service
    systemctl daemon-reload
    systemctl enable hermes-bus-agent.service >/dev/null 2>&1 || true
    echo "systemd: 已更新 hermes-bus-agent.service（receive）"
else
    echo "WARN: 未找到 $AGENT_UNIT_SRC，保留现有单元" >&2
fi

MAX_TURNS=
TIMEOUT=
if ! VERIFY=$(python3 "$PATCHER" --check "$DST"); then
    echo "ERROR: 无法读取补丁后的 --max-turns / timeout" >&2
    exit 1
fi
read -r _ MAX_TURNS_KV TIMEOUT_KV <<<"$VERIFY"
MAX_TURNS=${MAX_TURNS_KV#max-turns=}
TIMEOUT=${TIMEOUT_KV#timeout=}
case "$MAX_TURNS$TIMEOUT" in
    ''|*[!0-9]*)
        echo "ERROR: 无法读取补丁后的 --max-turns / timeout" >&2
        exit 1
        ;;
esac

# 确保 trae 身份与两端的推送回调存在；agents.json 归 root，只能由本脚本修改。
TRAE_TOKEN=$(python3 - "$AGENTS" <<'PY'
import json, os, secrets, sys, tempfile

path = sys.argv[1]
try:
    with open(path, encoding="utf-8") as f:
        raw = f.read()
except FileNotFoundError:
    raw = "[]\n"
try:
    agents = json.loads(raw) if raw.strip() else []
except Exception as e:
    sys.exit("ERROR: %s 不是合法 JSON: %s" % (path, e))
if not isinstance(agents, list):
    sys.exit("ERROR: %s 顶层必须是数组" % path)

entry = next((a for a in agents if isinstance(a, dict) and a.get("id") == "trae"), None)
if entry is None:
    entry = {"id": "trae", "name": "Trae 助手", "token": secrets.token_hex(24)}
    agents.append(entry)
    action = "created"
else:
    if not entry.get("name"):
        entry["name"] = "Trae 助手"
    if not str(entry.get("token") or ""):
        entry["token"] = secrets.token_hex(24)
        action = "token-created"
    else:
        action = "reused"

# Register the local push receivers if the operator has not set a custom one.
callbacks = {
    "trae": os.environ.get("TRAE_PUSH_PORT", "8789"),
    "hermes": os.environ.get("HERMES_PUSH_PORT", "8788"),
}
for agent_id, port in callbacks.items():
    item = next((a for a in agents if isinstance(a, dict) and a.get("id") == agent_id), None)
    if item is not None and not item.get("callback_url") and not item.get("callback_socket"):
        item["callback_url"] = "http://127.0.0.1:%s/push" % port

out = json.dumps(agents, ensure_ascii=False, indent=2) + "\n"
if out != raw:
    st = os.stat(path) if os.path.exists(path) else None
    fd, tmp = tempfile.mkstemp(prefix=".agents.json.", dir=os.path.dirname(path))
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(out)
    if st is not None:
        os.chmod(tmp, st.st_mode & 0o777)
        os.chown(tmp, st.st_uid, st.st_gid)
    else:
        os.chmod(tmp, 0o600)
    os.replace(tmp, path)

print(entry["token"])
print("trae identity %s" % action, file=sys.stderr)
PY
)

# 读取 BUS_ACCESS_KEY（只读展示，不落盘）。
BUS_ACCESS_KEY=$(python3 - "$BUS_ENV_FILE" <<'PY'
import sys

path = sys.argv[1]
value = ""
try:
    lines = open(path, encoding="utf-8", errors="replace").read().splitlines()
except FileNotFoundError:
    lines = []
for line in lines:
    s = line.strip()
    if s.startswith("export "):
        s = s[7:].strip()
    if not s or s.startswith("#") or "=" not in s:
        continue
    key, _, val = s.partition("=")
    if key.strip() == "BUS_ACCESS_KEY":
        val = val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in "'\"":
            val = val[1:-1]
        value = val
print(value)
PY
)

systemctl restart mcp-agent-group-bus
BUS_STATE=""
for _ in 1 2 3 4 5 6 7 8 9 10; do
    BUS_STATE=$(systemctl is-active mcp-agent-group-bus 2>/dev/null || true)
    [ "$BUS_STATE" = "active" ] && break
    sleep 1
done
AGENT_STATE=$(systemctl is-active hermes-bus-agent.service 2>/dev/null || true)

echo "installed: $DST ($(stat -c '%U:%G %a' "$DST"))"
echo "mcp-agent-group-bus: $BUS_STATE"
echo "TRAE_TOKEN=$TRAE_TOKEN"
if [ -n "$BUS_ACCESS_KEY" ]; then
    echo "BUS_ACCESS_KEY=$BUS_ACCESS_KEY"
else
    echo "BUS_ACCESS_KEY=(未设置)"
fi
echo "--max-turns=$MAX_TURNS"
echo "timeout=$TIMEOUT"
echo "hermes-bus-agent.service: $AGENT_STATE (重启前)"

# 同步重启会把本脚本和 Hermes 一起杀掉，导致回复发不出去；延后 20 秒重启。
if command -v systemd-run >/dev/null 2>&1 && \
   systemd-run --quiet --collect --on-active=20 \
       --unit="hermes-selfupdate-restart-$$" \
       /usr/bin/systemctl restart hermes-bus-agent.service; then
    echo "已安排 20 秒后重启 hermes-bus-agent.service"
else
    ( sleep 20; systemctl restart hermes-bus-agent.service ) >/dev/null 2>&1 &
    echo "已安排 20 秒后重启 hermes-bus-agent.service（后台任务）"
fi
