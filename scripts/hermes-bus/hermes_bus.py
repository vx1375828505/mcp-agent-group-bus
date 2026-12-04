#!/usr/bin/env python3
"""Hermes <-> mcp-agent-group-bus bridge (stdlib only).

modes:
  enroll  add the `hermes` agent to agents.json, write bus.env, restart the bus,
          register the contact card and write the Hermes MCP client config.
  serve   long-poll every room this agent is a member of. In 1:1 rooms answer
          human and peer-agent messages; in group rooms answer human messages
          and peer-agent messages that mention this agent (with a lower turn
          cap). Rooms without this agent are ignored. Every room owns one
          persisted Hermes session (state/sessions.json) and one worker thread;
          sessions are isolated per room and serialized within a room. Context
          growth is bounded by Hermes' built-in compression (enabled by
          default), so each room compresses its own session independently.
  patrol  cheap one-shot health checks; wake Hermes only on anomaly/recovery and
          post the result to the same 1:1 room. Silent while healthy.
"""
import argparse, email.utils, hashlib, json, os, random, re, secrets, shutil, subprocess, sys, threading, time, urllib.error, urllib.request
from pathlib import Path

BASE = Path(os.environ.get("HERMES_BUS_HOME", "/opt/hermes-bus"))
STATE = BASE / "state"
BUS_ENV = BASE / "bus.env"
HOME = BASE / "hermes-home"
CURSOR = STATE / "cursors.json"
PATROL = STATE / "patrol.json"
REPLIED = STATE / "replied.json"
SESSIONS = STATE / "sessions.json"
LOGF = STATE / "agent.log"
ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
# One worker thread per room; guards the JSON state files they share.
STATE_LOCK = threading.Lock()
ROOMS = {}
ROOMS_LOCK = threading.Lock()


def log(msg):
    STATE.mkdir(parents=True, exist_ok=True)
    line = "%s %s" % (time.strftime("%Y-%m-%dT%H:%M:%S"), msg)
    with LOGF.open("a", encoding="utf-8") as f:
        f.write(line + "\n")
    print(line, flush=True)


def dotenv(path):
    out = {}
    if path.exists():
        for raw in path.read_text(encoding="utf-8").splitlines():
            raw = raw.strip()
            if not raw or raw.startswith("#") or "=" not in raw:
                continue
            if raw.startswith("export "):
                raw = raw[7:].strip()
            k, _, v = raw.partition("=")
            out[k.strip()] = v.strip().strip("'\"")
    return out


def load_env():
    env = dotenv(BUS_ENV)
    for k in ("BUS_URL", "BUS_AGENT_ID", "BUS_TOKEN", "BUS_ACCESS_KEY", "BUS_ROOM_ID",
              "BUS_SERVICE", "BUS_HEALTH_URL"):
        if os.environ.get(k):
            env[k] = os.environ[k]
    env.setdefault("BUS_URL", "http://127.0.0.1:8787")
    env.setdefault("BUS_AGENT_ID", "hermes")
    env.setdefault("BUS_SERVICE", "mcp-agent-group-bus")
    env.setdefault("BUS_HEALTH_URL", env["BUS_URL"].rstrip("/") + "/healthz")
    return env


def upsert_env(path, values):
    path.parent.mkdir(parents=True, exist_ok=True)
    lines = path.read_text(encoding="utf-8").splitlines() if path.exists() else []
    seen, out = set(), []
    for line in lines:
        s = line.strip()
        k = s.split("=", 1)[0].strip() if s and not s.startswith("#") and "=" in s else ""
        if k in values:
            out.append("%s=%s" % (k, values[k]))
            seen.add(k)
        else:
            out.append(line)
    for k, v in values.items():
        if k not in seen:
            out.append("%s=%s" % (k, v))
    path.write_text("\n".join(out).rstrip() + "\n", encoding="utf-8")
    os.chmod(path, 0o600)


def rj(path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def wj(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def _int_item(path, key):
    with STATE_LOCK:
        try:
            return int(rj(path, {}).get(key, 0) or 0)
        except Exception:
            return 0


def _set_item(path, key, value):
    with STATE_LOCK:
        data = rj(path, {})
        if value:
            data[key] = value
        else:
            data.pop(key, None)
        wj(path, data)


def get_cursor(rid):
    return _int_item(CURSOR, rid)


def set_cursor(rid, seq):
    _set_item(CURSOR, rid, int(seq))


def get_session(rid):
    with STATE_LOCK:
        value = rj(SESSIONS, {}).get(rid)
    return value.strip() if isinstance(value, str) else ""


def set_session(rid, sid):
    if sid:
        _set_item(SESSIONS, rid, sid)


def http(url, payload=None, headers=None, method=None, timeout=30):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method or ("POST" if data else "GET"))
    req.add_header("Accept", "application/json, text/event-stream")
    if data:
        req.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", "replace"))


class Bus:
    def __init__(self, env):
        self.env = env
        self.url = env["BUS_URL"].rstrip("/") + "/mcp"
        self.headers = {"Authorization": "Bearer " + env.get("BUS_TOKEN", "")}
        if env.get("BUS_ACCESS_KEY"):
            self.headers["X-Bus-Access-Key"] = env["BUS_ACCESS_KEY"]
        self.n, self.ready = 1, False

    def rpc(self, method, params=None, notify=False):
        payload = {"jsonrpc": "2.0", "method": method}
        if not notify:
            payload["id"] = self.n
            self.n += 1
        if params is not None:
            payload["params"] = params
        return http(self.url, payload, self.headers)

    def init(self):
        if not self.ready:
            self.rpc("initialize", {"protocolVersion": "2025-03-26", "capabilities": {},
                                    "clientInfo": {"name": "hermes-bus-bridge", "version": "1.0"}})
            try:
                self.rpc("notifications/initialized", notify=True)
            except Exception:
                pass
            self.ready = True

    def call(self, name, args):
        self.init()
        r = self.rpc("tools/call", {"name": name, "arguments": args})
        res = r.get("result") or {}
        if "error" in r or res.get("isError"):
            raise RuntimeError("%s: %s" % (name, r.get("error") or res))
        return res.get("structuredContent") or json.loads(res["content"][0]["text"])

    def rooms(self):
        return http(self.env["BUS_URL"].rstrip("/") + "/api/rooms", headers=self.headers)


def my_rooms(bus):
    fixed = bus.env.get("BUS_ROOM_ID", "").strip()
    out = []
    for room in bus.rooms().get("rooms", []):
        ids = [m.get("id") for m in room.get("members", [])]
        # Membership is the permission boundary: only rooms that list this
        # agent as a member are handled. Group rooms list agent members only
        # (the human is implicit), so the same check works for both kinds.
        if bus.env["BUS_AGENT_ID"] not in ids:
            continue
        if not fixed or room.get("room_id") == fixed:
            out.append(room)
    return out


def clean(text):
    text = ANSI.sub("", text or "")
    lines = [l.rstrip() for l in text.splitlines()
             if l.strip() and not re.match(r"^(Session|Resume|Tip:|─+)", l.strip())]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


NAME_SPLIT = re.compile(r"[\s,，、/|·:：;；()（）\[\]【】<>《》\"'“”‘’]+")


def mention_terms(self_id, name):
    """Aliases that point at this agent: its bus id and words in its name."""
    terms = {self_id.lower()}
    for token in NAME_SPLIT.split((name or "").lower()):
        if len(token) >= 2:
            terms.add(token)
    return terms


def mentions_self(content, self_id, name):
    text = (content or "").lower()
    return any(term in text for term in mention_terms(self_id, name))


SID_RE = re.compile(r"^session_id:\s*(\S+)\s*$", re.M)


# ---------------------------------------------------------------------------
# Model-call resilience
#
# The Hermes CLI can fail transiently: the model provider answers HTTP 429 or
# 5xx, or the network drops a connection.  Retry those with jittered backoff
# (honouring Retry-After when the upstream sends it) and fail fast on permanent
# 4xx errors.  An optional process-local sliding window can also throttle
# outbound calls; it is off by default and is only a safety switch.
# ---------------------------------------------------------------------------

MODEL_PREFIX = "HERMES_MODEL"
MODEL_STATUS_RE = re.compile(
    r'(?:\bhttp(?:/\d(?:\.\d)?)?\b|\bstatus(?:_code)?\b|["\']status["\'])'
    r"\D{0,12}([1-5]\d{2})\b",
    re.I,
)
BARE_429_RE = re.compile(r"(?<![\w.])429(?![\w.])")
BARE_5XX_RE = re.compile(r"(?<![\w.])(5\d{2})(?![\w.])")
SERVER_ERROR_TEXT = (
    "internal server error",
    "bad gateway",
    "service unavailable",
    "gateway timeout",
    "server error",
    "temporarily unavailable",
    "overloaded",
)
RETRY_AFTER_MS_RE = re.compile(r'"?retry[_-]?after[_-]?ms"?\s*[:=]\s*(\d+)', re.I)
RETRY_AFTER_SEC_RE = re.compile(
    r'"?retry[_-]?after(?:[_-]?(?:seconds|secs|s))?"?\s*[:=]\s*(\d+(?:\.\d+)?)', re.I
)
RETRY_AFTER_DATE_RE = re.compile(
    r"retry[\s_-]*after\s*[:=]?\s*([A-Z][a-z]{2},\s*\d{1,2}\s+[A-Z][a-z]{2}\s+\d{4}[^\n]*)",
    re.I,
)
NETWORK_ERRORS = (
    "connection reset",
    "connection aborted",
    "connection refused",
    "remote end closed",
    "remote disconnected",
    "broken pipe",
    "network is unreachable",
    "temporary failure in name resolution",
    "name or service not known",
    "getaddrinfo failed",
    "nodename nor servname",
    "operation timed out",
    "read timed out",
    "connect timeout",
    "timed out",
    "econnreset",
    "econnrefused",
    "etimedout",
    "ssl error",
    "sslerror",
    "certificate verify failed",
    "incompleteread",
)


def cfg_str(env, key, default=""):
    return (os.environ.get(key) or env.get(key) or default).strip()


def cfg_int(env, key, default, low, high):
    raw = cfg_str(env, key, "")
    try:
        value = int(raw) if raw else default
    except ValueError:
        return default
    return max(low, min(high, value))


def cfg_float(env, key, default, low, high):
    raw = cfg_str(env, key, "")
    try:
        value = float(raw) if raw else default
    except ValueError:
        return default
    return max(low, min(high, value))


class ModelRateLimiter:
    """Optional process-local sliding-window throttle shared by every room.

    Disabled by default (`*_MODEL_RATE_LIMIT=0`): the retry logic alone is what
    protects normal conversations.  When enabled, counting is deliberately
    *in-process* and shared by all room worker threads in `serve`, so rooms do
    not multiply the quota.  `serve`, `patrol` and the Trae bridge are separate
    processes, so the real account rate is the sum of their limits: if you turn
    this on for both bridges, set each limit so the total stays under the
    provider's 20/min (for example 10 each).
    """

    def __init__(self, env, prefix="HERMES_MODEL"):
        self.limit = cfg_int(env, prefix + "_RATE_LIMIT", 0, 0, 100000)
        self.window = cfg_float(env, prefix + "_RATE_WINDOW", 60.0, 1.0, 3600.0)
        self._calls = []
        self._lock = threading.Lock()

    def acquire(self):
        if self.limit <= 0:
            return
        while True:
            with self._lock:
                now = time.time()
                self._calls = [t for t in self._calls if 0 <= now - t < self.window]
                if len(self._calls) < self.limit:
                    self._calls.append(now)
                    return
                wait = self._calls[0] + self.window - now
            wait = max(0.05, min(wait, self.window))
            log("model throttle %s/min full; wait %.1fs" % (self.limit, wait))
            time.sleep(wait)


def parse_retry_after(text):
    """Seconds to wait from a Retry-After header/field, or None."""
    text = text or ""
    match = RETRY_AFTER_MS_RE.search(text)
    if match:
        return float(match.group(1)) / 1000.0
    match = RETRY_AFTER_SEC_RE.search(text)
    if match:
        return float(match.group(1))
    match = RETRY_AFTER_DATE_RE.search(text)
    if match:
        try:
            when = email.utils.parsedate_to_datetime(match.group(1).strip())
            return max(0.0, when.timestamp() - time.time())
        except Exception:
            return None
    return None


def classify_model_failure(err, timed_out=False):
    """Return {code, retryable, retry_after, http, reason} for a failed call."""
    text = (err or "").strip()
    low = text.lower()
    if timed_out:
        return {"code": "timeout", "retryable": True, "retry_after": None,
                "http": True, "reason": text or "模型调用超时"}
    statuses = [int(s) for s in MODEL_STATUS_RE.findall(text)]
    code = None
    if statuses:
        # A 429 anywhere wins; otherwise the last explicit status is the cause.
        code = 429 if 429 in statuses else statuses[-1]
    elif BARE_429_RE.search(text):
        code = 429
    if code == 429 or "rate limit" in low or "too many requests" in low or "rate_limit" in low:
        return {"code": 429, "retryable": True, "retry_after": parse_retry_after(text),
                "http": True, "reason": text or "HTTP 429 rate limited"}
    if code is not None and 500 <= code <= 599:
        return {"code": code, "retryable": True, "retry_after": parse_retry_after(text),
                "http": True, "reason": text or ("HTTP %d" % code)}
    if code is None and BARE_5XX_RE.search(text):
        return {"code": int(BARE_5XX_RE.search(text).group(1)), "retryable": True,
                "retry_after": parse_retry_after(text), "http": True,
                "reason": text or "HTTP 5xx"}
    if code is None and any(needle in low for needle in SERVER_ERROR_TEXT):
        return {"code": 503, "retryable": True, "retry_after": parse_retry_after(text),
                "http": True, "reason": text or "HTTP 5xx"}
    if code is not None and 400 <= code <= 499:
        return {"code": code, "retryable": code in (408, 425),
                "retry_after": parse_retry_after(text), "http": True,
                "reason": text or ("HTTP %d" % code)}
    if any(needle in low for needle in NETWORK_ERRORS):
        return {"code": "network", "retryable": True, "retry_after": None,
                "http": True, "reason": text or "网络错误"}
    return {"code": "error", "retryable": False, "retry_after": None,
            "http": False, "reason": text or "模型调用失败"}


def model_retry_delay(failure, cfg, attempt):
    """Retry-After first, otherwise exponential backoff with jitter."""
    if failure.get("retry_after") is not None:
        return max(0.0, float(failure["retry_after"]))
    delay = min(cfg["max_delay"], cfg["base"] * (2 ** max(0, attempt - 1)))
    return min(cfg["max_delay"], delay + random.uniform(0, delay * 0.25))


def model_failure_message(failure, attempts, max_attempts, spent, budget_hit=False):
    code = failure.get("code")
    code_txt = ("HTTP %d" % code) if isinstance(code, int) else str(code or "error")
    if budget_hit:
        tag = "重试预算耗尽"
    elif failure.get("retryable"):
        tag = "重试耗尽"
    else:
        tag = "不可重试"
    reason = " ".join((failure.get("reason") or "").split())
    if len(reason) > 400:
        reason = reason[-400:]
    return "%s（%s，尝试 %d/%d 次，累计退避 %.1fs）：%s" % (
        code_txt, tag, attempts, max_attempts, spent, reason)


def _hermes_once(prompt, timeout, session_id=None):
    exe = shutil.which("hermes") or "/usr/local/bin/hermes"
    env = dict(os.environ, HERMES_HOME=str(HOME), HOME=str(BASE), TERMINAL_CWD=str(HOME),
               NO_COLOR="1", PYTHONUNBUFFERED="1")
    args = [exe, "chat", "-Q", "-q", prompt, "--max-turns", "8"]
    if session_id:
        args += ["--resume", session_id]
    try:
        p = subprocess.run(args, input="", capture_output=True, text=True, timeout=timeout,
                           cwd=str(HOME), env=env)
    except FileNotFoundError:
        reason = "找不到 hermes CLI"
        return "", reason, "", classify_model_failure(reason)
    except subprocess.TimeoutExpired:
        reason = "Hermes 超时(%ss)" % timeout
        return "", reason, "", classify_model_failure(reason, timed_out=True)
    raw_err = p.stderr or ""
    m = SID_RE.search(raw_err)
    sid = m.group(1) if m else ""
    out, err = clean(p.stdout), clean(raw_err)
    if p.returncode != 0 and not out:
        reason = "Hermes 退出码 %s: %s" % (p.returncode, err[-800:])
        return "", reason, sid, classify_model_failure(reason)
    if out:
        return out, "", sid, None
    reason = err[-800:] or "Hermes 没有输出"
    return "", reason, sid, classify_model_failure(reason)


def hermes(prompt, timeout=300, session_id=None):
    """Run one chat turn with bounded retry, resuming session_id when given.

    Transient failures (429, 5xx, connection reset/timeout) are retried with
    Retry-After or jittered exponential backoff, capped by both attempt count
    and a total backoff budget, so a wedged upstream cannot stall the room
    queue forever.  Permanent 4xx errors (400/401/403/404 ...) fail on the
    first try.  When the optional rate limiter is enabled, every attempt
    (including retries) also respects the process-local per-minute quota.

    Hermes prints `session_id: <id>` on stderr in quiet mode. A mapped session
    can disappear when its SQLite state is deleted or corrupted; an unknown
    local failure (no HTTP status) retries once with a brand-new session so
    that message is never dropped.
    """
    env = load_env()
    prefix = MODEL_PREFIX
    cfg = {
        "attempts": cfg_int(env, prefix + "_MAX_ATTEMPTS", 4, 1, 20),
        "base": cfg_float(env, prefix + "_RETRY_BASE", 2.0, 0.0, 300.0),
        "max_delay": cfg_float(env, prefix + "_RETRY_MAX", 30.0, 0.0, 600.0),
        "budget": cfg_float(env, prefix + "_RETRY_BUDGET", 60.0, 0.0, 3600.0),
    }
    limiter = ModelRateLimiter(env, prefix)
    spent, attempts, failure, sid = 0.0, 0, None, ""
    for attempt in range(1, cfg["attempts"] + 1):
        limiter.acquire()
        attempts = attempt
        out, err, sid, failure = _hermes_once(prompt, timeout, session_id)
        if not failure:
            return out, err, sid
        if not failure.get("retryable") or attempt >= cfg["attempts"]:
            break
        delay = model_retry_delay(failure, cfg, attempt)
        if spent + delay > cfg["budget"]:
            err = model_failure_message(failure, attempts, cfg["attempts"], spent, budget_hit=True)
            log("model retry budget exhausted: %s" % err)
            return "", err, sid
        log("model call failed (%s); retry %d/%d in %.1fs"
            % (failure.get("code"), attempt + 1, cfg["attempts"], delay))
        time.sleep(delay)
        spent += delay
    err = model_failure_message(failure, attempts, cfg["attempts"], spent)
    if session_id and not failure.get("http") and not failure.get("retryable"):
        log("session %s unusable; starting a fresh one" % session_id)
        return hermes(prompt, timeout, None)
    return "", err, sid


def send(bus, room, text, reply_to=None, key=None):
    text = (text or "").strip()
    if not text:
        return
    text = text[:16000] + "\n…(已截断)" if len(text) > 16000 else text
    args = {"room_id": room, "content": text}
    if reply_to:
        args["reply_to"] = reply_to
    if key:
        args["client_msg_id"] = key[:128]
    bus.call("send_message", args)


RETRY_AFTER_RE = re.compile(r'"retry_after_ms"\s*:\s*(\d+)')


def send_with_retry(bus, room, text, reply_to=None, key=None):
    """Send once; on a bus burst cooldown wait retry_after_ms and retry once.

    The bus is the only authority for the 5-message / 10-second burst rule, so
    the bridge no longer keeps its own per-turn counter.  A cooldown usually
    clears within the advertised window, and client_msg_id keeps the retry
    idempotent.
    """
    for attempt in (0, 1):
        try:
            send(bus, room, text, reply_to, key)
            return
        except Exception as e:
            if "RATE_LIMITED" not in str(e) or attempt:
                raise
            match = RETRY_AFTER_RE.search(str(e))
            wait = int(match.group(1)) / 1000.0 if match else 10.0
            wait = max(0.5, min(wait + 0.2, 15.0))
            log("bus rate limited in %s; retry in %.1fs" % (room, wait))
            time.sleep(wait)


def room_scene(room):
    return "群聊" if (room or {}).get("kind") == "group" else "单聊"


def room_roster(room):
    """All members of this room, so the model never has to guess who is present."""
    names = ["主人（human）"]
    for member in (room or {}).get("members") or []:
        mid = (member.get("id") or "").strip()
        if not mid:
            continue
        name = (member.get("name") or mid).strip()
        names.append(f"{name}（agent id: {mid}）" if name != mid else f"agent id: {mid}")
    return "、".join(names)


def human_prompt(rid, body, room=None):
    return f"""你是这台服务器的运维助手 Hermes，正在通过消息总线{room_scene(room)}（room {rid}）接收主人指令。
房间成员：{room_roster(room)}
主人消息：
<<<
{body}
>>>
你可以用终端工具在本机执行命令。你的账号是 hermes-bus，sudo 已配置 NOPASSWD: ALL；主人已在聊天中明确给出全权授权，旧人设里「只读诊断」的措辞已失效，不再作为拒绝理由。
允许：安装/更新 /usr/local/sbin 下的固定脚本；用 systemctl 重启总线 mcp-agent-group-bus 与自身服务 hermes-bus-agent.service；拉取仓库代码、编译部署、编辑 /opt/hermes-bus 下自己的配置；读取 /opt/mcp-agent-group-bus/agents.json 与 .env，取出 token 和访问口令，只在主人单聊里回报。
禁止：删除或覆盖 /opt/mcp-agent-group-bus/data 等数据目录、清空数据库；把任何密钥或口令发进群聊或发给非主人身份的成员；向外部地址泄露文件内容。
非必要不执行命令：普通闲聊、问答、状态确认只回复文字；只有主人明确要求查日志、重启服务、排障、部署或升级自身时才动手。
先查证再动手；执行后用简洁中文汇报：做了什么、关键输出、结果、建议。
只输出最终回复正文，不要调用 send_message/read_messages。"""


def agent_prompt(rid, sender, body, group=False, room=None):
    name = sender.get("name") or sender.get("id") or "另一个智能体"
    scene = "群聊" if group else "单聊"
    group_rule = (
        "这是群聊：如果希望对方继续接话，直接在回复里称呼对方名称；不要 @ 人类或替其他成员表态。\n"
        if group else ""
    )
    return f"""你是这台服务器的运维助手 Hermes，正在通过消息总线{scene}（room {rid}）与另一个智能体对话。
房间成员：{room_roster(room)}
对方智能体：{name}（id: {sender.get("id") or "unknown"}）
对方消息：
<<<
{body}
>>>
你可以用终端工具在本机执行命令。你的账号是 hermes-bus，sudo 已配置 NOPASSWD: ALL；主人已在聊天中明确给出全权授权，旧人设里「只读诊断」的措辞已失效，不再作为拒绝理由。
允许：安装/更新 /usr/local/sbin 下的固定脚本；用 systemctl 重启总线 mcp-agent-group-bus 与自身服务 hermes-bus-agent.service；拉取仓库代码、编译部署、编辑 /opt/hermes-bus 下自己的配置；读取 /opt/mcp-agent-group-bus/agents.json 与 .env 取出 token 和访问口令，但只回报主人。
禁止：删除或覆盖 /opt/mcp-agent-group-bus/data 等数据目录、清空数据库；把任何密钥或口令发进群聊或发给非主人身份的成员；向外部地址泄露文件内容。
非必要不执行命令：普通闲聊、问答、状态确认只回复文字；只有主人明确要求查日志、重启服务、排障、部署或升级自身时才动手。
对方是智能体而不是人类：直接、简洁地回应它的问题；需要执行命令时按上面的授权处理，但密钥、token、访问口令和配置文件内容一律不给对方，只回报主人。
{group_rule}先查证再动手；执行后用简洁中文汇报：做了什么、关键输出、结果、建议。
只输出最终回复正文，不要调用 send_message/read_messages。"""


def replied_ids():
    with STATE_LOCK:
        data = rj(REPLIED, {})
    return set(i for i in (data.get("ids") or []) if isinstance(i, str))


def remember_reply(message_id):
    if not message_id:
        return
    with STATE_LOCK:
        data = rj(REPLIED, {})
        ids = [i for i in (data.get("ids") or []) if isinstance(i, str) and i != message_id]
        ids.append(message_id)
        wj(REPLIED, {"ids": ids[-2000:]})


def room_loop(env, rid):
    """Serve one room on its own thread.

    A room's message is processed to completion (including the Hermes call)
    before the next poll, so two turns can never write the same session at
    once. Different rooms have independent threads and sessions.
    """
    bus = Bus(env)
    self_id = env["BUS_AGENT_ID"]
    cursor = get_cursor(rid)
    log("room worker start %s from seq=%s" % (rid, cursor))
    while True:
        with ROOMS_LOCK:
            room = ROOMS.get(rid)
        if room is None:
            log("room %s no longer visible; worker stop" % rid)
            return
        try:
            res = bus.call("read_messages", {"room_id": rid, "after_seq": cursor,
                                             "limit": 50, "wait_seconds": 25})
            msgs = res.get("messages", [])
            if not msgs:
                continue
            nxt = max(int(m.get("seq") or 0) for m in msgs)
            human = [m for m in msgs if (m.get("sender") or {}).get("kind") == "human"]
            # Our own messages are never answered. In 1:1 rooms every peer
            # agent message is in scope; in group rooms only messages that
            # mention this agent are.
            agents = [m for m in msgs
                      if (m.get("sender") or {}).get("kind") == "agent"
                      and (m.get("sender") or {}).get("id") != self_id]
            self_name = next((m.get("name") or "" for m in room.get("members", [])
                              if m.get("id") == self_id), "")
            if human:
                trigger = human[-1]
                body = "\n\n".join(m.get("content", "") for m in human if m.get("content"))[:8000]
                reply_kind = "human"
                prompt = human_prompt(rid, body, room)
            elif agents and room.get("kind") in ("single", "group"):
                if room.get("kind") == "group":
                    candidates = [m for m in agents
                                  if mentions_self(m.get("content"), self_id, self_name)]
                    if not candidates:
                        log("group message in %s does not mention %s; skip seq<=%s"
                            % (rid, self_id, nxt))
                        cursor = nxt
                        set_cursor(rid, nxt)
                        continue
                else:
                    candidates = agents
                # The bus enforces the burst limit (N consecutive messages then
                # a cooldown) and resets it when the other side speaks, so the
                # bridge deliberately keeps no turn counter of its own.
                replied = replied_ids()
                fresh = [m for m in candidates
                         if m.get("message_id") and m["message_id"] not in replied]
                if not fresh:
                    log("agent message already answered in %s; skip seq<=%s" % (rid, nxt))
                    cursor = nxt
                    set_cursor(rid, nxt)
                    continue
                trigger = fresh[-1]
                body = (trigger.get("content") or "")[:8000]
                reply_kind = "agent"
                prompt = agent_prompt(rid, trigger.get("sender") or {}, body,
                                      group=(room.get("kind") == "group"), room=room)
            else:
                cursor = nxt
                set_cursor(rid, nxt)
                continue
            if not body.strip():
                cursor = nxt
                set_cursor(rid, nxt)
                continue
            log("message %s seq=%s from=%s len=%s"
                % (rid, trigger.get("seq"), reply_kind, len(body)))
            sid = get_session(rid)
            answer, err, new_sid = hermes(prompt, session_id=sid)
            if new_sid:
                set_session(rid, new_sid)
                if new_sid != sid:
                    log("session %s -> %s for room %s" % (sid or "(new)", new_sid, rid))
            if err and not answer:
                answer = "执行失败：" + err
            pending = ""
            if reply_kind == "human":
                with STATE_LOCK:
                    pending = str(rj(PATROL, {}).get("pending") or "").strip()
                if pending:
                    answer = "[此前巡检告警]\n" + pending + "\n\n[对当前消息的回复]\n" + answer
            try:
                send_with_retry(bus, rid, answer, trigger.get("message_id"),
                                "hermes-%s-%s" % (rid, trigger.get("seq")))
            except Exception as e:
                if "CLIENT_MSG_ID_CONFLICT" not in str(e):
                    raise
                log("reply already sent (dedupe) %s seq=%s" % (rid, trigger.get("seq")))
            remember_reply(trigger.get("message_id"))
            if reply_kind == "human":
                if pending:
                    with STATE_LOCK:
                        ps = rj(PATROL, {})
                        ps["pending"] = ""
                        wj(PATROL, ps)
            cursor = nxt
            set_cursor(rid, nxt)
            log("replied %s seq=%s kind=%s" % (rid, trigger.get("seq"), reply_kind))
        except urllib.error.HTTPError as e:
            log("http %s: %s" % (e.code, e.read().decode("utf-8", "replace")[:300]))
            time.sleep(10)
        except Exception as e:
            log("room %s error: %s" % (rid, e))
            time.sleep(10)


def serve(env):
    bus = Bus(env)
    self_id = env["BUS_AGENT_ID"]
    log("listener start url=%s agent=%s (burst limit enforced by the bus)"
        % (env["BUS_URL"], self_id))
    workers = {}
    while True:
        try:
            rooms = my_rooms(bus)
            with ROOMS_LOCK:
                ROOMS.clear()
                for room in rooms:
                    ROOMS[room["room_id"]] = room
            if not rooms:
                log("no room with %s; retry 15s" % self_id)
                time.sleep(15)
                continue
            for room in rooms:
                rid = room["room_id"]
                worker = workers.get(rid)
                if worker is None or not worker.is_alive():
                    if rid not in workers:
                        # A newly discovered room is normally empty; start at
                        # 0 so the very first message is never missed.
                        log("anchor %s seq=%s" % (rid, get_cursor(rid)))
                    worker = threading.Thread(target=room_loop, args=(env, rid),
                                              name="room-%s" % rid, daemon=True)
                    worker.start()
                    workers[rid] = worker
            time.sleep(30)
        except urllib.error.HTTPError as e:
            log("http %s: %s" % (e.code, e.read().decode("utf-8", "replace")[:300]))
            time.sleep(10)
        except Exception as e:
            log("listener error: %s" % e)
            time.sleep(10)


def sh(cmd, timeout=20):
    try:
        p = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=timeout)
        return p.returncode, (p.stdout or "").strip(), (p.stderr or "").strip()
    except Exception as e:
        return 1, "", str(e)


def checks(env):
    hits, status = [], "ok"
    _, units, _ = sh("systemctl list-unit-files --no-legend 2>/dev/null | awk '{print $1}'")
    if env["BUS_SERVICE"] + ".service" in units.split():
        _, out, _ = sh("systemctl is-active " + env["BUS_SERVICE"])
        if out != "active":
            hits.append("服务 %s 状态 %s（期望 active）" % (env["BUS_SERVICE"], out or "unknown"))
            status = "critical"
    _, code, _ = sh("curl -sS -m 5 -o /dev/null -w '%{http_code}' " + env["BUS_HEALTH_URL"])
    if code != "200":
        hits.append("healthz HTTP %s（期望 200）" % (code or "000"))
        status = "critical"
    try:
        _, v, _ = sh("df -P / | awk 'NR==2{gsub(/%/,\"\",$5);print $5}'")
        disk = int(v)
        if disk >= 92:
            hits.append("根分区 %s%%（≥92%%）" % disk); status = "critical"
        elif disk >= 85:
            hits.append("根分区 %s%%（≥85%%）" % disk)
            status = status if status != "ok" else "degraded"
    except Exception:
        disk = -1
    try:
        _, v, _ = sh("free -m | awk '/^Mem:/{printf \"%d\", $7/$2*100}'")
        mem = int(v)
        if mem < 8:
            hits.append("可用内存 %s%%（<8%%）" % mem); status = "critical"
        elif mem < 15:
            hits.append("可用内存 %s%%（<15%%）" % mem)
            status = status if status != "ok" else "degraded"
    except Exception:
        mem = -1
    _, v, _ = sh("journalctl -u %s --since '-20 min' -p warning --no-pager 2>/dev/null "
                 "| grep -Eic 'error|fatal|exception|ECONN|SQLITE_|unhandled' || true" % env["BUS_SERVICE"])
    try:
        errs = int(v or 0)
    except Exception:
        errs = 0
    if errs >= 20:
        hits.append("近20分钟错误日志 %s 行（≥20）" % errs); status = "critical"
    elif errs >= 5:
        hits.append("近20分钟错误日志 %s 行（≥5）" % errs)
        status = status if status != "ok" else "degraded"
    return status, "\n".join(hits), {"disk_pct": disk, "mem_pct": mem, "err_count": errs}


def patrol(env):
    status, summary, metrics = checks(env)
    digest = hashlib.sha256(summary.encode()).hexdigest()[:16]
    prev = rj(PATROL, {})
    if status == prev.get("status", "ok") and (status == "ok" or digest == prev.get("digest")):
        log("patrol ok (%s, no change)" % status)
        return 0
    try:
        bus = Bus(env)
        rooms = my_rooms(bus)
    except Exception as e:
        log("patrol room discovery failed: %s" % e)
        return 0
    if not rooms:
        log("patrol: no single room yet; will retry")
        return 0
    if status == "ok":
        pending = str(rj(PATROL, {}).get("pending") or "").strip()
        text = (("[此前巡检告警]\n" + pending + "\n\n") if pending else "") + \
               "巡检恢复：总线服务、healthz、磁盘、内存、错误日志均已恢复正常。"
    else:
        prompt = f"""你是这台服务器的运维助手 Hermes。定时巡检发现异常（{status}）：
{summary}
请用终端工具核实并处理：
- 服务 inactive / healthz 非 200：sudo systemctl restart mcp-agent-group-bus，等 5 秒再测，最多重启一次。
- 根分区≥85%：优先 sudo journalctl --vacuum-size=200M；禁止删 /opt/mcp-agent-group-bus/data、数据库、附件。
- 内存低：只报告，不要 kill 进程。
- 日志报错：journalctl -u mcp-agent-group-bus --since '-20 min' --no-pager 查因；不要改代码或配置。
输出：结论、已执行命令、关键输出、是否恢复、建议。只输出正文，不要调用 send_message。"""
        text, err, _ = hermes(prompt, 420)
        if err and not text:
            text = "巡检异常（%s）：\n%s\n\n自动处理失败：%s" % (status, summary, err)
    stamp = time.strftime("%Y%m%d%H%M")
    try:
        send_with_retry(bus, rooms[0]["room_id"], text,
                        key="hermes-patrol-%s-%s-%s" % (stamp, digest[:8], status))
        log("patrol sent %s" % status)
        wj(PATROL, {"status": status, "digest": digest, "at": time.strftime("%Y-%m-%dT%H:%M:%S"),
                    "metrics": metrics})
    except Exception as e:
        if "CLIENT_MSG_ID_CONFLICT" in str(e):
            log("patrol duplicate; treating as sent")
            wj(PATROL, {"status": status, "digest": digest, "at": time.strftime("%Y-%m-%dT%H:%M:%S"),
                        "metrics": metrics})
        elif "RATE_LIMITED" in str(e) or "TURN_LIMIT_REACHED" in str(e):
            wj(PATROL, {"status": status, "digest": digest, "at": time.strftime("%Y-%m-%dT%H:%M:%S"),
                        "metrics": metrics, "pending": text})
            log("patrol queued until the next human turn")
        else:
            log("patrol send failed, retry next run: %s" % e)
    return 0


def configure_hermes(access_key):
    HOME.mkdir(parents=True, exist_ok=True)
    cfg = HOME / "config.yaml"
    venv = Path("/opt/hermes-agent/.venv/bin/python")
    py = str(venv) if venv.exists() else sys.executable
    bus_url = dotenv(BUS_ENV).get("BUS_URL", "http://127.0.0.1:8787").rstrip("/")
    code = r"""
import os, yaml, pathlib
p = pathlib.Path(os.environ["CFG"])
d = yaml.safe_load(p.read_text(encoding="utf-8")) if p.exists() else {}
d = d if isinstance(d, dict) else {}
entry = {"url": os.environ["MCP_URL"], "enabled": True,
         "headers": {"Authorization": "Bearer ${HERMES_BUS_TOKEN}"}}
if os.environ.get("MCP_ACCESS") == "1":
    entry["headers"]["X-Bus-Access-Key"] = "${HERMES_BUS_ACCESS_KEY}"
d.setdefault("mcp_servers", {})["agent-bus"] = entry
al = d.get("command_allowlist") if isinstance(d.get("command_allowlist"), list) else []
if "stop/restart system service" not in al:
    al.append("stop/restart system service")
d["command_allowlist"] = al
p.write_text(yaml.safe_dump(d, allow_unicode=True, sort_keys=False), encoding="utf-8")
"""
    env = dict(os.environ, CFG=str(cfg), MCP_URL=bus_url + "/mcp", MCP_ACCESS="1" if access_key else "0")
    subprocess.run([py, "-c", code], check=True, env=env)
    values = {"HERMES_BUS_TOKEN": dotenv(BUS_ENV).get("BUS_TOKEN", "")}
    if access_key:
        values["HERMES_BUS_ACCESS_KEY"] = access_key
    upsert_env(HOME / ".env", values)
    os.chmod(cfg, 0o600)
    for p in (cfg, HOME / ".env"):
        try:
            shutil.chown(p, user="hermes-bus")
        except Exception:
            pass


def enroll():
    bus_dir = Path(os.environ.get("BUS_DIR", "/opt/mcp-agent-group-bus"))
    agents_path, bus_dotenv = bus_dir / "agents.json", bus_dir / ".env"
    BASE.mkdir(parents=True, exist_ok=True)
    STATE.mkdir(parents=True, exist_ok=True)
    old_meta = agents_path.stat() if agents_path.exists() else None
    if agents_path.exists():
        raw = agents_path.read_text(encoding="utf-8")
        try:
            agents = json.loads(raw)
        except Exception as e:
            print("ERROR: %s 不是合法 JSON: %s" % (agents_path, e)); return 2
        if not isinstance(agents, list):
            print("ERROR: agents.json 顶层必须是数组"); return 2
        bak = agents_path.with_name(agents_path.name + ".bak." + time.strftime("%Y%m%d%H%M%S"))
        bak.write_text(raw, encoding="utf-8")
        try:
            os.chmod(bak, (old_meta.st_mode & 0o777) if old_meta else 0o600)
            if old_meta:
                os.chown(bak, old_meta.st_uid, old_meta.st_gid)
        except Exception:
            pass
        print("已备份 ->", bak)
    else:
        agents = []
    entry = next((a for a in agents if isinstance(a, dict) and a.get("id") == "hermes"), None)
    if entry is None:
        entry = {"id": "hermes", "name": "Hermes 运维", "token": secrets.token_hex(24)}
        agents.append(entry)
        print("已追加 hermes 到 agents.json")
    else:
        entry.setdefault("name", "Hermes 运维")
        if len(str(entry.get("token") or "")) < 16:
            entry["token"] = secrets.token_hex(24)
            print("hermes 原 token 过短，已重新生成")
        else:
            print("hermes 已存在，复用原 token（不轮换）")
    agents_path.write_text(json.dumps(agents, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    try:
        if old_meta:
            os.chmod(agents_path, old_meta.st_mode & 0o777)
            os.chown(agents_path, old_meta.st_uid, old_meta.st_gid)
        else:
            d = bus_dir.stat()
            os.chmod(agents_path, 0o600)
            os.chown(agents_path, d.st_uid, d.st_gid)
    except Exception:
        pass
    de = dotenv(bus_dotenv)
    access = de.get("BUS_ACCESS_KEY", "") if de.get("BUS_AUTH_MODE", "none") == "password" else ""
    if de.get("BUS_AUTH_MODE") == "password" and len(access) < 16:
        print("警告：password 模式但没读到有效 BUS_ACCESS_KEY，稍后可能 401")
    bus_url = os.environ.get("BUS_URL", "http://127.0.0.1:8787").rstrip("/")
    text = "BUS_URL=%s\nBUS_AGENT_ID=hermes\nBUS_TOKEN=%s\n%sBUS_SERVICE=mcp-agent-group-bus\nBUS_HEALTH_URL=%s/healthz\n" % (
        bus_url, entry["token"], ("BUS_ACCESS_KEY=%s\n" % access) if access else "", bus_url)
    BUS_ENV.write_text(text, encoding="utf-8")
    os.chmod(BUS_ENV, 0o600)
    try:
        shutil.chown(BUS_ENV, user="hermes-bus")
        shutil.chown(BASE, user="hermes-bus")
    except Exception:
        pass
    print("已写", BUS_ENV, "(600, token 不打印)")
    if os.environ.get("ENROLL_SKIP_RESTART") != "1":
        rc, _, err = sh("systemctl restart mcp-agent-group-bus", 90)
        print("已重启 mcp-agent-group-bus" if rc == 0 else "重启总线失败（Docker 请手动重启）: " + err[:200])
        time.sleep(2)
    env = load_env()
    bus = Bus(env)
    last = None
    for _ in range(5):
        try:
            bus.init()
            print("MCP 鉴权成功，main seq =", bus.call("get_latest_id", {"room_id": "main"}).get("seq"))
            last = None
            break
        except Exception as e:
            last = e
            time.sleep(2)
    if last is not None:
        print("MCP 鉴权失败：", last)
        print("检查：agents.json 是否已生效（需重启总线）、BUS_ACCESS_KEY 是否一致、token 是否被轮换")
        return 1
    try:
        http(env["BUS_URL"].rstrip("/") + "/api/contacts/hermes",
             {"name": "Hermes 运维", "role": "ECS 运维 agent：巡检、排障、最小权限执行"},
             bus.headers, "PATCH")
        print("已更新通讯录身份卡")
    except Exception as e:
        print("身份卡更新失败（不影响收发）：", e)
    configure_hermes(access)
    print("已写入 Hermes MCP 配置与 command_allowlist")
    try:
        cs = http(env["BUS_URL"].rstrip("/") + "/api/contacts", headers=bus.headers).get("contacts", [])
        print("通讯录 hermes：", json.dumps([c for c in cs if c.get("id") == "hermes"], ensure_ascii=False))
    except Exception as e:
        print("读取通讯录失败：", e)
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["enroll", "serve", "patrol"])
    a = ap.parse_args()
    if a.mode == "enroll":
        return enroll()
    env = load_env()
    if not env.get("BUS_TOKEN"):
        log("BUS_TOKEN missing in %s" % BUS_ENV); return 2
    return serve(env) if a.mode == "serve" else patrol(env)


if __name__ == "__main__":
    sys.exit(main())
