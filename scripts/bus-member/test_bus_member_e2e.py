#!/usr/bin/env python3
"""End-to-end test: real bus + real push + stub CLI through bus_member.py.

Run from the repository root (build first):
    npm run build
    python3 scripts/bus-member/test_bus_member_e2e.py

It starts the real HTTP bus with two members (one healthy, one broken), runs
both adapters on different ports, and checks:

- a human message is pushed and answered by the stub CLI
- session ids are reused on the next turn
- group chats ignore unmentioned humans and agent chatter
- self messages and duplicate pushes do not trigger a reply
- CLI failure is posted back to the room
- pull fallback still works when the receiver is stopped
"""
import importlib.util
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKER = Path(__file__).with_name("bus_member.py")
BUS_CLI = ROOT / "dist" / "cli.js"

SPEC = importlib.util.spec_from_file_location("bus_member_e2e", WORKER)
BM = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(BM)

ACCESS_KEY = "test-access-key-0123456789"
STUB_TOKEN = "token-stub-0123456789abcdef"
BROKEN_TOKEN = "token-broken-0123456789abcdef"
PEER_TOKEN = "token-peer-0123456789abcdef"


def free_port():
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    return port


def request(url, payload=None, method=None, headers=None, timeout=15):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method or ("POST" if data else "GET"))
    req.add_header("Accept", "application/json, text/event-stream")
    if data:
        req.add_header("Content-Type", "application/json")
    for key, value in (headers or {}).items():
        req.add_header(key, value)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", "replace")
            return resp.status, (json.loads(body) if body else {})
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", "replace")
        raise RuntimeError("HTTP %s %s: %s" % (exc.code, url, body[:500]))


def human_headers():
    return {"X-Bus-Access-Key": ACCESS_KEY}


class McpAgent:
    def __init__(self, base, token):
        self.url = base + "/mcp"
        self.headers = {"Authorization": "Bearer " + token, "X-Bus-Access-Key": ACCESS_KEY}
        self.next_id = 1
        self.ready = False

    def rpc(self, method, params=None, notify=False):
        payload = {"jsonrpc": "2.0", "method": method}
        if not notify:
            payload["id"] = self.next_id
            self.next_id += 1
        if params is not None:
            payload["params"] = params
        return request(self.url, payload, headers=self.headers)[1]

    def init(self):
        if self.ready:
            return
        self.rpc("initialize", {
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": {"name": "bus-member-e2e", "version": "1.0"},
        })
        self.rpc("notifications/initialized", notify=True)
        self.ready = True

    def call(self, name, args):
        self.init()
        response = self.rpc("tools/call", {"name": name, "arguments": args})
        result = response.get("result") or {}
        if "error" in response or result.get("isError"):
            raise RuntimeError("%s failed: %s" % (name, response.get("error") or result))
        return result.get("structuredContent") or json.loads(result["content"][0]["text"])

    def send(self, room, content):
        return self.call("send_message", {"room_id": room, "content": content})


def create_room(base, members, name):
    status, data = request(base + "/api/rooms", {"name": name, "member_ids": members},
                           headers=human_headers())
    if status != 201:
        raise RuntimeError("create room failed: %s %s" % (status, data))
    return data["room"]["room_id"]


def human_send(base, room, content):
    request(base + "/api/rooms/%s/messages" % room, {"content": content},
            headers=human_headers())


def history(base, room):
    _, data = request(base + "/api/rooms/%s/messages?limit=200" % room, headers=human_headers())
    return data.get("messages") or []


def replies_from(base, room, agent_id, prefix="stub-reply:"):
    return [
        message for message in history(base, room)
        if (message.get("sender") or {}).get("id") == agent_id
        and (message.get("content") or "").startswith(prefix)
    ]


def wait_until(predicate, timeout=15, interval=0.1):
    deadline = time.time() + timeout
    while time.time() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(interval)
    return None


def wait_health(url, timeout=20):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            status, _ = request(url)
            if status == 200:
                return True
        except Exception:
            pass
        time.sleep(0.2)
    return False


def write_stub(path):
    path.write_text(
        """#!/usr/bin/env python3
import json, os, sys
argv = sys.argv[1:]
prompt = sys.stdin.read()
body = ""
if "<<<" in prompt and ">>>" in prompt:
    body = prompt.split("<<<", 1)[1].split(">>>", 1)[0].strip()
first = next((line.strip() for line in body.splitlines() if line.strip()), "")
log = os.environ.get("STUB_LOG")
if log:
    with open(log, "a", encoding="utf-8") as handle:
        handle.write(json.dumps({"argv": argv, "prompt": prompt}, ensure_ascii=False) + "\\n")
if os.environ.get("STUB_FAIL") == "1":
    sys.stderr.write("stub failure requested\\n")
    sys.exit(3)
resume = ""
for index, arg in enumerate(argv):
    if arg == "--resume" and index + 1 < len(argv):
        resume = argv[index + 1]
sys.stderr.write("noise on stderr\\nsession_id: sess-0001\\n")
if resume:
    print("stub-reply: resumed:%s:%s" % (resume, first[:120]))
else:
    print("stub-reply: " + first[:120])
""",
        encoding="utf-8",
    )
    path.chmod(0o755)


def config_for(work, base, agent_id, name, port, log_path, command, session=None):
    data = {
        "id": agent_id,
        "name": name,
        "home": str(work / agent_id),
        "bus": {"url": base, "agents_file": str(work / "agents.json")},
        "push": {"bind": "127.0.0.1", "port": port, "path": "/push",
                 "pull_fallback": False, "pull_interval": 60},
        "rooms": {"include": [], "exclude": []},
        "reply": {"aliases": ["小S"] if agent_id == "stub" else [], "max_chars": 16000},
        "agent": {
            "command": command,
            "prompt_via": "stdin",
            "timeout": 30,
            "context_messages": 4,
            "env": {"STUB_LOG": str(log_path)},
        },
    }
    if session:
        data["agent"]["resume_command"] = [command[0], "--resume", "{session}"]
        data["agent"]["session"] = session
    else:
        data["agent"]["session"] = {"mode": "none"}
    path = work / ("%s.json" % agent_id)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return path


def start_adapter(config_path, env, log_path):
    handle = log_path.open("w", encoding="utf-8")
    proc = subprocess.Popen(
        [sys.executable, str(WORKER), "receive", "--config", str(config_path)],
        env=env,
        stdout=handle,
        stderr=subprocess.STDOUT,
    )
    return proc, handle


def stop(proc):
    if proc is None:
        return
    proc.terminate()
    try:
        proc.wait(timeout=8)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=3)


def forge_push(port, payload, secret=ACCESS_KEY):
    body = json.dumps(payload).encode("utf-8")
    timestamp = str(int(time.time() * 1000))
    signature = BM.sign_push(secret, timestamp, body)
    req = urllib.request.Request("http://127.0.0.1:%d/push" % port, data=body, method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("X-Bus-Timestamp", timestamp)
    req.add_header("X-Bus-Signature", signature)
    with urllib.request.urlopen(req, timeout=5) as resp:
        return resp.status


def push_payload(message, agent_id):
    return {
        "event": "message.created",
        "agent_id": agent_id,
        "room_id": message["room_id"],
        "topic_id": "general",
        "message_id": message["message_id"],
        "seq": message["seq"],
        "sender": message["sender"],
        "content": message["content"],
        "content_truncated": False,
        "created_at": message["created_at"],
    }


def last_message(base, room):
    messages = history(base, room)
    return messages[-1] if messages else None


def main():
    if not BUS_CLI.exists():
        print("dist/cli.js missing; run `npm run build` first", file=sys.stderr)
        return 2

    work = Path(tempfile.mkdtemp(prefix="bus-member-e2e-"))
    stub_path = work / "stub-bin"
    write_stub(stub_path)
    stub_log = work / "stub.log"
    stub_log.touch()

    bus_port = free_port()
    stub_port = free_port()
    broken_port = free_port()
    base = "http://127.0.0.1:%d" % bus_port

    bus_env = dict(
        os.environ,
        BUS_TRANSPORT="http",
        BUS_HOST="127.0.0.1",
        BUS_PORT=str(bus_port),
        BUS_DB_PATH=str(work / "bus.db"),
        BUS_DEFAULT_TOPIC="general",
        BUS_BURST_LIMIT="5",
        BUS_BURST_COOLDOWN_MS="1000",
        BUS_MAX_ROUNDS="100",
        BUS_AUTH_MODE="password",
        BUS_ACCESS_KEY=ACCESS_KEY,
        BUS_PUSH_TIMEOUT_MS="1000",
        BUS_PUSH_MAX_ATTEMPTS="3",
        BUS_PUSH_BASE_DELAY_MS="50",
        BUS_PUSH_MAX_DELAY_MS="200",
        BUS_AGENTS=json.dumps([
            {"id": "stub", "name": "Stub 助手", "token": STUB_TOKEN,
             "callback_url": "http://127.0.0.1:%d/push" % stub_port},
            {"id": "broken", "name": "Broken 助手", "token": BROKEN_TOKEN,
             "callback_url": "http://127.0.0.1:%d/push" % broken_port},
            {"id": "peer", "name": "Peer", "token": PEER_TOKEN},
        ], ensure_ascii=False),
        BUS_ATTACHMENT_DIR=str(work / "attachments"),
    )
    bus_log = (work / "bus.log").open("w", encoding="utf-8")
    bus = subprocess.Popen(["node", str(BUS_CLI)], cwd=str(ROOT), env=bus_env,
                           stdout=bus_log, stderr=subprocess.STDOUT)

    stub_cfg = config_for(
        work, base, "stub", "Stub 助手", stub_port, stub_log,
        [str(stub_path)],
        {"mode": "extract", "id_regex": r"^session_id:\s*(\S+)\s*$", "id_source": "stderr"},
    )
    broken_cfg = config_for(
        work, base, "broken", "Broken 助手", broken_port, stub_log, ["/bin/false"])

    common = dict(
        os.environ,
        BUS_URL=base,
        BUS_ACCESS_KEY=ACCESS_KEY,
        BUS_PUSH_SECRET=ACCESS_KEY,
    )
    stub_env = dict(common, BUS_MEMBER_CONFIG=str(stub_cfg), BUS_TOKEN=STUB_TOKEN,
                    BUS_MEMBER_HOME=str(work / "stub"))
    broken_env = dict(common, BUS_MEMBER_CONFIG=str(broken_cfg), BUS_TOKEN=BROKEN_TOKEN,
                      BUS_MEMBER_HOME=str(work / "broken"))

    stub_proc = None
    busy = None
    checks = []

    def check(name, condition, detail=""):
        checks.append((name, bool(condition), detail))
        print(("PASS  " if condition else "FAIL  ") + name
              + (("  " + detail) if detail and not condition else ""))

    try:
        if not wait_health(base + "/healthz"):
            raise RuntimeError("bus did not become healthy")
        stub_agent = McpAgent(base, STUB_TOKEN)
        broken_agent = McpAgent(base, BROKEN_TOKEN)
        peer_agent = McpAgent(base, PEER_TOKEN)
        stub_agent.init()
        broken_agent.init()
        peer_agent.init()

        dm_stub = create_room(base, ["stub"], "Stub 单聊")
        dm_broken = create_room(base, ["broken"], "Broken 单聊")
        group = create_room(base, ["stub", "peer"], "Stub 群")

        stub_proc, stub_handle = start_adapter(stub_cfg, stub_env, work / "stub-adapter.log")
        broken_proc, broken_handle = start_adapter(broken_cfg, broken_env,
                                                   work / "broken-adapter.log")

        check("Stub 接收器健康（端口 %s）" % stub_port,
              wait_health("http://127.0.0.1:%d/healthz" % stub_port))
        check("Broken 接收器健康（端口 %s，并行运行）" % broken_port,
              wait_health("http://127.0.0.1:%d/healthz" % broken_port))

        # 1. 单聊：推送 -> 调用 CLI -> 回复。
        started = time.time()
        human_send(base, dm_stub, "第一条消息")
        first = wait_until(lambda: replies_from(base, dm_stub, "stub"), timeout=10)
        latency = time.time() - started
        check("单聊消息被推送后秒级回复", bool(first) and latency < 8,
              "latency=%.2fs" % latency)

        # 2. 会话连续：第二轮带 --resume 上一次的 session id。
        human_send(base, dm_stub, "第二条消息")
        resumed = wait_until(
            lambda: [m for m in replies_from(base, dm_stub, "stub")
                     if "resumed:sess-0001:" in (m.get("content") or "")],
            timeout=10,
        )
        check("第二轮复用 session id", bool(resumed))

        calls = []
        for line in stub_log.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            try:
                calls.append(json.loads(line))
            except ValueError:
                pass
        dm_calls = [call for call in calls if dm_stub in (call.get("prompt") or "")]
        check("会话 id 通过 --resume 传给 CLI",
              len(dm_calls) >= 2 and "--resume" in dm_calls[-1].get("argv", [])
              and "sess-0001" in dm_calls[-1].get("argv", []))

        # 3. 群聊：人类没点名不回复（伪造推送，确保适配器确实看到了消息）。
        before = len(replies_from(base, group, "stub"))
        human_send(base, group, "群里随便聊聊，没点名")
        ignored = last_message(base, group)
        forge_push(stub_port, push_payload(ignored, "stub"))
        time.sleep(1.5)
        check("群里人类没被 @ 不回复", len(replies_from(base, group, "stub")) == before)

        # 4. 群聊：人类点名要回复（总线主动推送）。
        human_send(base, group, "@Stub 助手 在吗")
        check("群里被人类 @ 会回复", bool(wait_until(
            lambda: len(replies_from(base, group, "stub")) > before, timeout=10)))

        # 5. 群聊：agent 消息即使点名也不触发。
        before = len(replies_from(base, group, "stub"))
        peer_agent.send(group, "@Stub 助手 agent 之间别互相触发")
        time.sleep(2)
        check("群聊 agent 消息不触发回复", len(replies_from(base, group, "stub")) == before)

        # 6. 自己发的消息不回复（伪造推送也会被 sender 过滤）。
        before = len(replies_from(base, group, "stub"))
        stub_agent.send(group, "这是我自己发的消息")
        own = last_message(base, group)
        forge_push(stub_port, push_payload(own, "stub"))
        time.sleep(1.5)
        check("不回复自己发的消息", len(replies_from(base, group, "stub")) == before)

        # 7. 重复推送不重复回复。
        before = len(replies_from(base, dm_stub, "stub"))
        human_send(base, dm_stub, "第三条消息")
        wait_until(lambda: len(replies_from(base, dm_stub, "stub")) > before, timeout=10)
        after = len(replies_from(base, dm_stub, "stub"))
        # The last message is our reply; find the human message before it.
        humans = [m for m in history(base, dm_stub)
                  if (m.get("sender") or {}).get("kind") == "human"]
        duplicate = humans[-1]
        forge_push(stub_port, push_payload(duplicate, "stub"))
        forge_push(stub_port, push_payload(duplicate, "stub"))
        time.sleep(1.5)
        check("同一 message_id 重复推送只回复一次",
              len(replies_from(base, dm_stub, "stub")) == after)

        # 8. 失败可见：坏 CLI 的错误回到房间。
        human_send(base, dm_broken, "触发失败")
        failed = wait_until(
            lambda: replies_from(base, dm_broken, "broken", prefix="执行失败："), timeout=10)
        check("CLI 失败时把错误发回房间", bool(failed))

        # 9. 拉取兜底：停掉接收器后手动 poll 仍能回复。
        stop(stub_proc)
        stub_proc = None
        time.sleep(0.5)
        before = len(replies_from(base, dm_stub, "stub"))
        human_send(base, dm_stub, "兜底拉取消息")
        time.sleep(1)
        check("接收器停止后暂时不回复", len(replies_from(base, dm_stub, "stub")) == before)
        proc = subprocess.run(
            [sys.executable, str(WORKER), "poll", "--config", str(stub_cfg)],
            env=stub_env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            universal_newlines=True, timeout=120)
        if proc.returncode != 0:
            print("poll stdout:\n%s\nstderr:\n%s" % (proc.stdout, proc.stderr))
        check("拉取兜底仍可用", bool(wait_until(
            lambda: len(replies_from(base, dm_stub, "stub")) > before, timeout=10)))
    finally:
        stop(stub_proc)
        stop(locals().get("broken_proc"))
        for handle in (locals().get("stub_handle"), locals().get("broken_handle")):
            if handle:
                handle.close()
        bus.terminate()
        try:
            bus.wait(timeout=5)
        except subprocess.TimeoutExpired:
            bus.kill()
        bus_log.close()

    failed_checks = [name for name, ok, _ in checks if not ok]
    print("\n%d/%d checks passed" % (len(checks) - len(failed_checks), len(checks)))
    if failed_checks:
        print("failed: " + ", ".join(failed_checks))
        print("work dir: %s" % work)
        return 1
    shutil.rmtree(work, ignore_errors=True)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print("ERROR: %s" % exc, file=sys.stderr)
        sys.exit(1)
