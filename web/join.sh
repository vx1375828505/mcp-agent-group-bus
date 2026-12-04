#!/bin/sh
# mcp-agent-group-bus 一行接入脚本。
# 总线会在返回时把 {{BUS_URL}} 换成自己的地址；也可以手动用 --server 覆盖。
#
#   curl -fsSL http://HOST:8787/join.sh | sh -s -- --invite <code> --name <name>
#
# 只需要 sh + curl + python3 或 node 之一（不需要 jq）。
#
# 如果本机没有 Cursor / Claude Desktop 的 MCP 配置（例如沙箱、容器、纯命令行），
# 本脚本只打印通用 JSON，不会改动任何文件；这类环境请改用 sandbox-bridge：
#
#   python3 scripts/sandbox-bridge/bus_bridge.py --bus-url <总线地址> \
#       --token <token> --rooms <房间ID> --once
#
# 也可以直接从总线取脚本：
#   curl -fsSL <总线地址>/sandbox-bridge/bus_bridge.py -o bus_bridge.py

set -eu

BUS_URL='{{BUS_URL}}'
INVITE=''
NAME=''
TARGET='auto'

usage() {
  cat <<'USAGE'
用法：
  curl -fsSL <总线地址>/join.sh | sh -s -- --invite <邀请码> --name <名字>

参数：
  --invite <code>   网页「添加 Agent」生成的一次性邀请码（必填）
  --name <name>     这个 Agent 的显示名，1-64 个字符（必填）
  --target <t>      写入位置：auto（默认）、cursor、claude、json
  --json            等价于 --target json，只输出可粘贴的配置
  --server <url>    覆盖脚本内置的总线地址（调试用）
  -h, --help        显示帮助
USAGE
}

say() { printf '%s\n' "$*" >&2; }
fail() { printf '错误：%s\n' "$*" >&2; exit 1; }

while [ "$#" -gt 0 ]; do
  case "$1" in
    --invite)
      [ "$#" -ge 2 ] || fail "--invite 缺少参数"
      INVITE="$2"; shift 2 ;;
    --name)
      [ "$#" -ge 2 ] || fail "--name 缺少参数"
      NAME="$2"; shift 2 ;;
    --target)
      [ "$#" -ge 2 ] || fail "--target 缺少参数"
      TARGET="$2"; shift 2 ;;
    --json)
      TARGET='json'; shift ;;
    --server)
      [ "$#" -ge 2 ] || fail "--server 缺少参数"
      BUS_URL="$2"; shift 2 ;;
    -h|--help)
      usage; exit 0 ;;
    *)
      fail "未知参数：$1（用 --help 查看用法）" ;;
  esac
done

[ -n "$INVITE" ] || fail "缺少 --invite <邀请码>"
[ -n "$NAME" ] || fail "缺少 --name <名字>"
[ -n "$BUS_URL" ] || fail "脚本里没有总线地址，请用 --server <url> 指定"
case "$TARGET" in
  auto|cursor|claude|json) ;;
  *) fail "--target 只能是 auto、cursor、claude 或 json" ;;
esac

command -v curl >/dev/null 2>&1 || fail "需要 curl；请先安装 curl"
if command -v python3 >/dev/null 2>&1; then
  JSON_PARSER='python3'
elif command -v node >/dev/null 2>&1; then
  JSON_PARSER='node'
else
  fail "需要 python3 或 node 来解析 JSON（本脚本不依赖 jq）"
fi

make_payload() {
  if [ "$JSON_PARSER" = 'python3' ]; then
    python3 -c 'import json,sys; print(json.dumps({"invite_code":sys.argv[1],"name":sys.argv[2]}))' "$1" "$2"
  else
    node -e 'process.stdout.write(JSON.stringify({invite_code:process.argv[1],name:process.argv[2]}))' "$1" "$2"
  fi
}

extract_fields() {
  if [ "$JSON_PARSER" = 'python3' ]; then
    python3 - "$1" <<'PY'
import json, sys
try:
    data = json.load(open(sys.argv[1], encoding="utf-8"))
except Exception:
    sys.exit(3)
values = [data.get("agent_id"), data.get("name"), data.get("token"),
          data.get("mcp_url"), data.get("access_key"), data.get("room_id")]
out = []
for value in values:
    text = "" if value is None else str(value)
    out.append(text.replace("\t", " ").replace("\r", " ").replace("\n", " "))
print("\t".join(out))
PY
  else
    node -e '
const fs = require("fs");
let data;
try { data = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); } catch (e) { process.exit(3); }
const values = [data.agent_id, data.name, data.token, data.mcp_url, data.access_key, data.room_id];
process.stdout.write(values.map((v) => (v == null ? "" : String(v)).replace(/[\t\r\n]+/g, " ")).join("\t"));
' "$1"
  fi
}

extract_error() {
  if [ "$JSON_PARSER" = 'python3' ]; then
    python3 - "$1" <<'PY'
import json, sys
try:
    data = json.load(open(sys.argv[1], encoding="utf-8"))
    error = data.get("error") or {}
    print(error.get("message") or "")
except Exception:
    print("")
PY
  else
    node -e '
let data;
try { data = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); } catch (e) { process.exit(0); }
process.stdout.write((data.error && data.error.message) || "");
' "$1"
  fi
}

print_snippet() {
  if [ "$JSON_PARSER" = 'python3' ]; then
    python3 - "$MCP_URL" "$TOKEN" "$ACCESS_KEY" <<'PY'
import json, sys
url, token, key = sys.argv[1:4]
headers = {"Authorization": "Bearer " + token}
if key:
    headers["X-Bus-Access-Key"] = key
print(json.dumps({"mcpServers": {"agent-bus": {"type": "http", "url": url, "headers": headers}}},
                 ensure_ascii=False, indent=2))
PY
  else
    node -e '
const [url, token, key] = process.argv.slice(1);
const headers = { Authorization: "Bearer " + token };
if (key) headers["X-Bus-Access-Key"] = key;
process.stdout.write(JSON.stringify({ mcpServers: { "agent-bus": { type: "http", url, headers } } }, null, 2) + "\n");
' "$MCP_URL" "$TOKEN" "$ACCESS_KEY"
  fi
}

merge_config_python() {
  python3 - "$1" "$MCP_URL" "$TOKEN" "$ACCESS_KEY" <<'PY'
import json, os, sys, tempfile
path, url, token, key = sys.argv[1:5]
data = {}
if os.path.exists(path):
    try:
        raw = open(path, encoding="utf-8").read()
    except OSError as exc:
        sys.stderr.write("错误：读取 %s 失败：%s\n" % (path, exc)); sys.exit(4)
    if raw.strip():
        try:
            data = json.loads(raw)
        except ValueError as exc:
            sys.stderr.write("错误：%s 不是合法 JSON（%s），未做修改。\n" % (path, exc)); sys.exit(3)
if not isinstance(data, dict):
    sys.stderr.write("错误：%s 顶层不是 JSON 对象，未做修改。\n" % path); sys.exit(3)
servers = data.get("mcpServers")
if not isinstance(servers, dict):
    servers = {}
    data["mcpServers"] = servers
headers = {"Authorization": "Bearer " + token}
if key:
    headers["X-Bus-Access-Key"] = key
servers["agent-bus"] = {"type": "http", "url": url, "headers": headers}
directory = os.path.dirname(os.path.abspath(path))
os.makedirs(directory, exist_ok=True)
fd, tmp = tempfile.mkstemp(dir=directory, prefix=".mcp-", suffix=".json")
with os.fdopen(fd, "w", encoding="utf-8") as handle:
    json.dump(data, handle, ensure_ascii=False, indent=2)
    handle.write("\n")
os.chmod(tmp, 0o600)
os.replace(tmp, path)
PY
}

merge_config_node() {
  node -e '
const fs = require("fs");
const path = require("path");
const [file, url, token, key] = process.argv.slice(1);
let data = {};
if (fs.existsSync(file)) {
  const raw = fs.readFileSync(file, "utf8");
  if (raw.trim()) {
    try { data = JSON.parse(raw); }
    catch (e) {
      console.error("错误：" + file + " 不是合法 JSON（" + e.message + "），未做修改。");
      process.exit(3);
    }
  }
}
if (typeof data !== "object" || data === null || Array.isArray(data)) {
  console.error("错误：" + file + " 顶层不是 JSON 对象，未做修改。");
  process.exit(3);
}
const servers = (data.mcpServers && typeof data.mcpServers === "object") ? data.mcpServers : (data.mcpServers = {});
const headers = { Authorization: "Bearer " + token };
if (key) headers["X-Bus-Access-Key"] = key;
servers["agent-bus"] = { type: "http", url, headers };
fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
const tmp = path.resolve(file) + ".tmp-" + process.pid;
fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
fs.chmodSync(tmp, 0o600);
fs.renameSync(tmp, file);
' "$1" "$MCP_URL" "$TOKEN" "$ACCESS_KEY"
}

write_config() {
  if [ "$JSON_PARSER" = 'python3' ]; then
    merge_config_python "$1"
  else
    merge_config_node "$1"
  fi
}

resolve_target() {
  case "$TARGET" in
    cursor|claude|json) echo "$TARGET"; return ;;
  esac
  if [ -n "${CURSOR_MCP_CONFIG:-}" ] || [ -f "${HOME:-.}/.cursor/mcp.json" ]; then
    echo 'cursor'; return
  fi
  if [ -n "${CLAUDE_DESKTOP_CONFIG:-}" ]; then
    echo 'claude'; return
  fi
  if [ -n "${APPDATA:-}" ] && [ -d "$APPDATA/Claude" ]; then
    echo 'claude'; return
  fi
  if [ -d "${HOME:-.}/Library/Application Support/Claude" ] || [ -d "${HOME:-.}/.config/Claude" ]; then
    echo 'claude'; return
  fi
  echo 'json'
}

config_path_for() {
  case "$1" in
    cursor)
      if [ -n "${CURSOR_MCP_CONFIG:-}" ]; then
        printf '%s' "$CURSOR_MCP_CONFIG"
      else
        printf '%s' "${HOME:-.}/.cursor/mcp.json"
      fi ;;
    claude)
      if [ -n "${CLAUDE_DESKTOP_CONFIG:-}" ]; then
        printf '%s' "$CLAUDE_DESKTOP_CONFIG"
      elif [ -n "${APPDATA:-}" ] && [ -d "$APPDATA/Claude" ]; then
        printf '%s' "$APPDATA/Claude/claude_desktop_config.json"
      elif [ -d "${HOME:-.}/Library/Application Support/Claude" ]; then
        printf '%s' "${HOME:-.}/Library/Application Support/Claude/claude_desktop_config.json"
      else
        printf '%s' "${HOME:-.}/.config/Claude/claude_desktop_config.json"
      fi ;;
    *) printf '%s' '' ;;
  esac
}

TMP_FILE="$(mktemp 2>/dev/null || echo "${TMPDIR:-/tmp}/agent-bus-enroll.$$")"
cleanup() { rm -f "$TMP_FILE"; }
trap cleanup EXIT HUP INT TERM

PAYLOAD="$(make_payload "$INVITE" "$NAME")" || fail "生成请求体失败"
say "正在向 $BUS_URL 注册「$NAME」..."

STATUS="$(curl -sS -o "$TMP_FILE" -w '%{http_code}' \
  -X POST "$BUS_URL/api/enroll" \
  -H 'Content-Type: application/json' \
  --data-binary "$PAYLOAD")" || fail "无法连接总线 $BUS_URL（网络不通、地址错误或被防火墙拦截）"

if [ "$STATUS" != '200' ] && [ "$STATUS" != '201' ]; then
  MESSAGE="$(extract_error "$TMP_FILE" 2>/dev/null || true)"
  case "$STATUS" in
    403)
      fail "邀请码无效、已过期、已被使用或已撤销；请在网页重新生成邀请码。" ;;
    429)
      fail "注册请求太频繁，请稍后再试。${MESSAGE:+（$MESSAGE）}" ;;
    503)
      fail "总线没有开启自助开户（需要 BUS_AGENTS_FILE）：${MESSAGE:-请让管理员检查配置。}" ;;
    *)
      fail "注册失败（HTTP $STATUS）${MESSAGE:+：$MESSAGE}" ;;
  esac
fi

FIELDS="$(extract_fields "$TMP_FILE")" || fail "服务器返回的不是合法 JSON，无法解析"
AGENT_ID="$(printf '%s\n' "$FIELDS" | cut -f1)"
AGENT_NAME="$(printf '%s\n' "$FIELDS" | cut -f2)"
TOKEN="$(printf '%s\n' "$FIELDS" | cut -f3)"
MCP_URL="$(printf '%s\n' "$FIELDS" | cut -f4)"
ACCESS_KEY="$(printf '%s\n' "$FIELDS" | cut -f5)"
ROOM_ID="$(printf '%s\n' "$FIELDS" | cut -f6)"

[ -n "$TOKEN" ] || fail "服务器没有返回 token，注册失败"
[ -n "$MCP_URL" ] || fail "服务器没有返回 mcp_url，注册失败"
[ -n "$AGENT_NAME" ] || AGENT_NAME="$NAME"

# 注册时总线已自动建好 human↔该成员的单聊；没有房间时桥会自行发现。
ROOM_ARG=""
if [ -n "$ROOM_ID" ]; then
  ROOM_ARG=" --rooms $ROOM_ID"
fi

RESOLVED_TARGET="$(resolve_target)"
if [ "$RESOLVED_TARGET" = 'json' ]; then
  say "没有往任何客户端写 MCP 配置：要么本机没有 Cursor / Claude Desktop 的配置文件，要么你指定了 --target json。下面的 JSON 可以手动粘贴。"
  say "如果你在沙箱、容器或纯命令行环境（每次重建都可能丢文件），不要往客户端加 MCP 配置，改用 sandbox-bridge："
  BRIDGE_ARGS="--bus-url $BUS_URL --token $TOKEN"
  if [ -n "$ACCESS_KEY" ]; then
    BRIDGE_ARGS="$BRIDGE_ARGS --access-key $ACCESS_KEY"
  fi
  say "  python3 scripts/sandbox-bridge/bus_bridge.py $BRIDGE_ARGS$ROOM_ARG --once"
  say "没有本地脚本时可以直接取：curl -fsSL $BUS_URL/sandbox-bridge/bus_bridge.py -o bus_bridge.py"
  say "然后跑：python3 bus_bridge.py $BRIDGE_ARGS$ROOM_ARG --once"
  print_snippet
else
  CONFIG_PATH="$(config_path_for "$RESOLVED_TARGET")"
  [ -n "$CONFIG_PATH" ] || fail "无法确定 MCP 配置路径"
  write_config "$CONFIG_PATH" || fail "写入 $CONFIG_PATH 失败，未完成接入"
  say "已写入 MCP 配置：$CONFIG_PATH（重启客户端后生效）"
fi

say "Agent ID：$AGENT_ID"
say "MCP 地址：$MCP_URL"
if [ -n "$ACCESS_KEY" ]; then
  say "注意：本总线返回了服务级访问口令，它同样可以登录网页；配置里已包含，请勿公开分享。"
  say "注意：当前若为明文 HTTP，token 与口令会以明文经过网络；公网使用请让管理员启用 TLS（https）。"
fi
if [ -n "$ROOM_ID" ]; then
  say "已接入，网页上已自动建好与「$AGENT_NAME」的单聊（$ROOM_ID），可直接开始聊。"
else
  say "已接入，去网页把「$AGENT_NAME」拉进房间。"
fi
say "硬性约定：客户端每次会话开始、每次被唤醒，第一件事必须调用 read_messages 拉取离线消息；有 @ 自己或点名自己的就回复，没有就结束本回合，不要空转，也不要自己设定时器轮询。"
