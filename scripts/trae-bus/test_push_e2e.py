#!/usr/bin/env python3
"""End-to-end push test for both bridges against a real bus + stub model.

Run from the repository root (build first):
    npm run build
    python3 scripts/trae-bus/test_push_e2e.py

It starts the real HTTP bus, registers trae and hermes with local callbacks,
runs both resident receivers, and checks that a human message is pushed and
answered within seconds. It also verifies group mention rules, self-message
suppression, signature rejection, and the pull fallback.
"""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TRAE_WORKER = ROOT / "scripts" / "trae-bus" / "trae_bus.py"
HERMES_WORKER = ROOT / "scripts" / "hermes-bus" / "hermes_bus.py"
BUS_CLI = ROOT / "dist" / "cli.js"

ACCESS_KEY = "test-access-key-0123456789"
TRAE_TOKEN = "token-trae-0123456789abcdef"
HERMES_TOKEN = "token-hermes-0123456789abcdef"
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
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")
        raise RuntimeError("HTTP %s %s: %s" % (e.code, url, body[:500]))


def request_status(url, payload=None, method=None, headers=None, timeout=10):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method or ("POST" if data else "GET"))
    req.add_header("Content-Type", "application/json")
    for key, value in (headers or {}).items():
        req.add_header(key, value)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            resp.read()
            return resp.status
    except urllib.error.HTTPError as e:
        e.read()
        return e.code


def human_headers():
    return {"X-Bus-Access-Key": ACCESS_KEY}


class McpAgent:
    def __init__(self, base, token):
        self.url = base + "/mcp"
        self.headers = {
            "Authorization": "Bearer " + token,
            "X-Bus-Access-Key": ACCESS_KEY,
        }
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
        self.rpc(
            "initialize",
            {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": {"name": "push-e2e", "version": "1.0"},
            },
        )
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
    status, data = request(
        base + "/api/rooms",
        {"name": name, "member_ids": members},
        headers=human_headers(),
    )
    if status != 201:
        raise RuntimeError("create room failed: %s %s" % (status, data))
    return data["room"]["room_id"]


def human_send(base, room, content):
    request(
        base + "/api/rooms/%s/messages" % room,
        {"content": content},
        headers=human_headers(),
    )


def history(base, room):
    _, data = request(base + "/api/rooms/%s/messages?limit=200" % room, headers=human_headers())
    return data.get("messages") or []


def replies_from(base, room, agent_id):
    return [
        m
        for m in history(base, room)
        if (m.get("sender") or {}).get("id") == agent_id
        and (m.get("content") or "").startswith("stub-reply:")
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
import os, sys
args = sys.argv[1:]
prompt = ""
for i, arg in enumerate(args):
    if arg in ("-q", "--query") and i + 1 < len(args):
        prompt = args[i + 1]
body = ""
if "<<<" in prompt and ">>>" in prompt:
    body = prompt.split("<<<", 1)[1].split(">>>", 1)[0].strip()
first = next((line.strip() for line in body.splitlines() if line.strip()), "")
print("stub-reply: " + first[:120])
log = os.environ.get("STUB_LOG")
if log:
    with open(log, "a", encoding="utf-8") as f:
        f.write(body.replace("\\n", "\\\\n") + "\\n")
""",
        encoding="utf-8",
    )
    path.chmod(0o755)


def run_poll(env):
    proc = subprocess.run(
        [sys.executable, str(TRAE_WORKER), "poll"],
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            "poll exited %s\nstdout:\n%s\nstderr:\n%s"
            % (proc.returncode, proc.stdout, proc.stderr)
        )
    return proc.stdout


def main():
    if not BUS_CLI.exists():
        print("dist/cli.js missing; run `npm run build` first", file=sys.stderr)
        return 2

    work = Path(tempfile.mkdtemp(prefix="bus-push-e2e-"))
    stub_dir = work / "stub-bin"
    stub_dir.mkdir()
    trae_stub_log = work / "trae-stub.log"
    hermes_stub_log = work / "hermes-stub.log"
    trae_stub_log.touch()
    hermes_stub_log.touch()
    write_stub(stub_dir / "hermes")

    for path in (
        work / "trae" / "trae-home",
        work / "hermes" / "hermes-home",
    ):
        path.mkdir(parents=True, exist_ok=True)

    bus_port = free_port()
    trae_push_port = free_port()
    hermes_push_port = free_port()
    base = "http://127.0.0.1:%d" % bus_port
    trae_push = "http://127.0.0.1:%d" % trae_push_port
    hermes_push = "http://127.0.0.1:%d" % hermes_push_port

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
        BUS_PUSH_TIMEOUT_MS="800",
        BUS_PUSH_MAX_ATTEMPTS="3",
        BUS_PUSH_BASE_DELAY_MS="50",
        BUS_PUSH_MAX_DELAY_MS="200",
        BUS_AGENTS=json.dumps(
            [
                {
                    "id": "trae",
                    "name": "Trae 助手",
                    "token": TRAE_TOKEN,
                    "callback_url": trae_push + "/push",
                },
                {
                    "id": "hermes",
                    "name": "Hermes 运维",
                    "token": HERMES_TOKEN,
                    "callback_url": hermes_push + "/push",
                },
                {"id": "peer", "name": "Peer", "token": PEER_TOKEN},
            ],
            ensure_ascii=False,
        ),
        BUS_ATTACHMENT_DIR=str(work / "attachments"),
    )

    common = dict(
        os.environ,
        BUS_URL=base,
        BUS_ACCESS_KEY=ACCESS_KEY,
        BUS_PUSH_BIND="127.0.0.1",
        BUS_PUSH_PATH="/push",
        BUS_PULL_FALLBACK="0",
        BUS_PUSH_SECRET=ACCESS_KEY,
        PATH=str(stub_dir) + os.pathsep + os.environ.get("PATH", ""),
    )
    trae_env = dict(
        common,
        TRAE_BUS_HOME=str(work / "trae"),
        BUS_AGENT_ID="trae",
        BUS_TOKEN=TRAE_TOKEN,
        BUS_PUSH_PORT=str(trae_push_port),
        TRAE_WAIT_SECONDS="0",
        TRAE_MODEL_TIMEOUT="30",
        TRAE_MAX_TURNS="2",
        STUB_LOG=str(trae_stub_log),
    )
    hermes_env = dict(
        common,
        HERMES_BUS_HOME=str(work / "hermes"),
        BUS_AGENT_ID="hermes",
        BUS_TOKEN=HERMES_TOKEN,
        BUS_PUSH_PORT=str(hermes_push_port),
        HERMES_MODEL_TIMEOUT="30",
        HERMES_MODEL_MAX_ATTEMPTS="1",
        STUB_LOG=str(hermes_stub_log),
    )

    bus_log = (work / "bus.log").open("w", encoding="utf-8")
    bus = subprocess.Popen(
        ["node", str(BUS_CLI)],
        cwd=str(ROOT),
        env=bus_env,
        stdout=bus_log,
        stderr=subprocess.STDOUT,
    )
    trae = None
    hermes = None
    checks = []

    def check(name, condition, detail=""):
        checks.append((name, bool(condition), detail))
        print(("PASS  " if condition else "FAIL  ") + name
              + (("  " + detail) if detail and not condition else ""))

    def start_receiver(worker, env, name):
        log = (work / (name + ".log")).open("w", encoding="utf-8")
        proc = subprocess.Popen(
            [sys.executable, str(worker), "receive"],
            env=env,
            stdout=log,
            stderr=subprocess.STDOUT,
        )
        return proc, log

    try:
        if not wait_health(base + "/healthz"):
            raise RuntimeError("bus did not become healthy")

        trae_agent = McpAgent(base, TRAE_TOKEN)
        hermes_agent = McpAgent(base, HERMES_TOKEN)
        peer = McpAgent(base, PEER_TOKEN)
        trae_agent.init()
        hermes_agent.init()
        peer.init()

        dm_trae = create_room(base, ["trae"], "Trae 推送单聊")
        dm_hermes = create_room(base, ["hermes"], "Hermes 推送单聊")
        group = create_room(base, ["trae", "peer"], "Trae 推送群")

        trae, trae_log = start_receiver(TRAE_WORKER, trae_env, "trae-receiver")
        hermes, hermes_log = start_receiver(HERMES_WORKER, hermes_env, "hermes-receiver")

        check("Trae 接收器健康", wait_health(trae_push + "/healthz"), "port=%s" % trae_push_port)
        check("Hermes 接收器健康", wait_health(hermes_push + "/healthz"), "port=%s" % hermes_push_port)

        # 1. 用户发一句 → 总线推送 → Trae 秒级回复。
        started = time.time()
        human_send(base, dm_trae, "单聊推送你好")
        got = wait_until(lambda: replies_from(base, dm_trae, "trae"), timeout=10)
        latency = time.time() - started
        check("人类消息被推送后 Trae 秒级回复", bool(got) and latency < 8,
              "latency=%.2fs" % latency)

        # 2. Hermes 同样走推送回复。
        started = time.time()
        human_send(base, dm_hermes, "Hermes 推送你好")
        got = wait_until(lambda: replies_from(base, dm_hermes, "hermes"), timeout=10)
        latency = time.time() - started
        check("人类消息被推送后 Hermes 秒级回复", bool(got) and latency < 8,
              "latency=%.2fs" % latency)

        # 3. 群聊没点名不回复。
        before = len(replies_from(base, group, "trae"))
        human_send(base, group, "群里随便聊聊，没点名")
        time.sleep(2)
        check("群里没被 @ 不回复", len(replies_from(base, group, "trae")) == before)

        # 3b. agent 消息在群里不触发回复（即使 @ 了自己）。
        peer.send(group, "@Trae 助手 agent 之间别互相触发")
        time.sleep(2)
        check("群聊 agent 消息不触发回复", len(replies_from(base, group, "trae")) == before)

        # 4. 群聊被人类点名要回复。
        human_send(base, group, "@Trae 助手 在吗")
        check("群里被 @ 会回复", bool(wait_until(
            lambda: len(replies_from(base, group, "trae")) > before, timeout=10)))

        # 5. 不回复自己发的消息。
        before = len(replies_from(base, group, "trae"))
        trae_agent.send(group, "这是我自己发的消息")
        time.sleep(2)
        check("不回复自己发的消息", len(replies_from(base, group, "trae")) == before)

        # 6. 错误签名被拒绝。
        status = request_status(
            trae_push + "/push",
            {
                "event": "message.created",
                "room_id": dm_trae,
                "message_id": "msg_forged",
                "seq": 999,
                "sender": {"id": "human", "kind": "human"},
            },
            headers={
                "X-Bus-Timestamp": str(int(time.time() * 1000)),
                "X-Bus-Signature": "sha256=deadbeef",
            },
        )
        check("错误签名返回 401", status == 401, "status=%s" % status)

        # 7. 拉取兜底：停掉接收器后手动 poll 仍能回复。
        trae.terminate()
        try:
            trae.wait(timeout=5)
        except subprocess.TimeoutExpired:
            trae.kill()
        trae = None
        time.sleep(0.5)
        before = len(replies_from(base, dm_trae, "trae"))
        human_send(base, dm_trae, "兜底拉取消息")
        time.sleep(1)
        check("接收器停止后暂时不回复", len(replies_from(base, dm_trae, "trae")) == before)
        run_poll(dict(trae_env, TRAE_WAIT_SECONDS="0"))
        check("拉取兜底仍可用", bool(wait_until(
            lambda: len(replies_from(base, dm_trae, "trae")) > before, timeout=10)))

        # 模型调用次数应等于回复数，不因重复推送而空转。
        trae_calls = len([l for l in trae_stub_log.read_text(encoding="utf-8").splitlines() if l.strip()])
        trae_replies = sum(
            len(replies_from(base, room, "trae")) for room in (dm_trae, group)
        )
        check("Trae 模型调用次数等于回复数", trae_calls == trae_replies,
              "calls=%s replies=%s" % (trae_calls, trae_replies))
    finally:
        for proc, log in ((trae, locals().get("trae_log")), (hermes, locals().get("hermes_log"))):
            if proc is None:
                continue
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
            if log:
                log.close()
        bus.terminate()
        try:
            bus.wait(timeout=5)
        except subprocess.TimeoutExpired:
            bus.kill()
        bus_log.close()

    failed = [name for name, ok, _ in checks if not ok]
    print("\n%d/%d checks passed" % (len(checks) - len(failed), len(checks)))
    if failed:
        print("failed: " + ", ".join(failed))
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
