#!/usr/bin/env python3
"""End-to-end test for the Trae listener against a real bus + stub model.

Run from the repository root:
    python3 scripts/trae-bus/test_e2e.py

The test starts the real HTTP bus on a random local port, seeds a `trae` and a
`peer` agent, puts a stub `hermes` executable first on PATH, and drives the
listener one long-poll pass at a time.  No network or real model access.
"""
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
WORKER = Path(__file__).with_name("trae_bus.py")
BUS_CLI = ROOT / "dist" / "cli.js"

ACCESS_KEY = "test-access-key-0123456789"
TRAE_TOKEN = "token-trae-0123456789abcdef"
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
                "clientInfo": {"name": "trae-e2e", "version": "1.0"},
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


def stub_replies(base, room):
    return [
        m
        for m in history(base, room)
        if (m.get("sender") or {}).get("id") == "trae"
        and (m.get("content") or "").startswith("stub-reply:")
    ]


def wait_health(base, timeout=20):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            status, _ = request(base + "/healthz")
            if status == 200:
                return
        except Exception:
            pass
        time.sleep(0.2)
    raise RuntimeError("bus did not become healthy")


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
        [sys.executable, str(WORKER), "poll"],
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

    work = Path(tempfile.mkdtemp(prefix="trae-bus-e2e-"))
    stub_dir = work / "stub-bin"
    stub_dir.mkdir()
    stub_log = work / "stub.log"
    trae_home = work / "trae-home"
    trae_home.mkdir(parents=True)
    stub_log.touch()
    write_stub(stub_dir / "hermes")

    port = free_port()
    base = "http://127.0.0.1:%d" % port
    bus_env = dict(
        os.environ,
        BUS_TRANSPORT="http",
        BUS_HOST="127.0.0.1",
        BUS_PORT=str(port),
        BUS_DB_PATH=str(work / "bus.db"),
        BUS_DEFAULT_TOPIC="general",
        BUS_BURST_LIMIT="5",
        BUS_BURST_COOLDOWN_MS="1000",
        BUS_MAX_ROUNDS="100",
        BUS_AUTH_MODE="password",
        BUS_ACCESS_KEY=ACCESS_KEY,
        BUS_AGENTS=json.dumps(
            [
                {"id": "trae", "name": "Trae 助手", "token": TRAE_TOKEN},
                {"id": "peer", "name": "Hermes 运维", "token": PEER_TOKEN},
            ],
            ensure_ascii=False,
        ),
        BUS_ATTACHMENT_DIR=str(work / "attachments"),
    )
    bus_log = (work / "bus.log").open("w", encoding="utf-8")
    bus = subprocess.Popen(
        ["node", str(BUS_CLI)],
        cwd=str(ROOT),
        env=bus_env,
        stdout=bus_log,
        stderr=subprocess.STDOUT,
    )

    worker_env = dict(
        os.environ,
        TRAE_BUS_HOME=str(work / "trae"),
        BUS_URL=base,
        BUS_AGENT_ID="trae",
        BUS_TOKEN=TRAE_TOKEN,
        BUS_ACCESS_KEY=ACCESS_KEY,
        TRAE_WAIT_SECONDS="0",
        TRAE_MODEL_TIMEOUT="30",
        TRAE_MAX_TURNS="2",
        STUB_LOG=str(stub_log),
        PATH=str(stub_dir) + os.pathsep + os.environ.get("PATH", ""),
    )
    (Path(worker_env["TRAE_BUS_HOME"]) / "trae-home").mkdir(parents=True, exist_ok=True)

    checks = []

    def check(name, condition, detail=""):
        checks.append((name, bool(condition), detail))
        print(("PASS  " if condition else "FAIL  ") + name + (("  " + detail) if detail and not condition else ""))

    try:
        wait_health(base)
        trae = McpAgent(base, TRAE_TOKEN)
        peer = McpAgent(base, PEER_TOKEN)
        trae.init()
        peer.init()

        dm = create_room(base, ["trae"], "Trae 助手")
        group = create_room(base, ["trae", "peer"], "Trae 测试群")
        cap_group = create_room(base, ["trae", "peer"], "Trae 封顶群")

        # Anchor every room at its current tail before sending anything.
        run_poll(worker_env)

        # 1. 单聊：没有 @ 也要回。
        human_send(base, dm, "单聊你好")
        run_poll(worker_env)
        check("单聊里对方说话会回复", len(stub_replies(base, dm)) == 1)

        # 2. 群聊：人类没点名不回复。
        human_send(base, group, "群里随便聊聊，没点名")
        run_poll(worker_env)
        check("群里人类没被 @ 不回复", len(stub_replies(base, group)) == 0)

        # 2b. 群聊：agent 消息即使 @ 自己也不触发接话。
        peer.send(group, "@Trae 助手 agent 之间别互相触发")
        run_poll(worker_env)
        check("群里 agent 消息不触发回复", len(stub_replies(base, group)) == 0)

        # 3. 群聊：人类 @ 自己才回复。
        human_send(base, group, "@Trae 助手 在吗")
        run_poll(worker_env)
        check("群里被人类 @ 会回复", len(stub_replies(base, group)) == 1)

        # 4. 同一 message_id 不重复回；游标回退也不重复回。
        before = len(stub_replies(base, group))
        run_poll(worker_env)
        cursor_file = Path(worker_env["TRAE_BUS_HOME"]) / "state" / "cursors.json"
        cursors = json.loads(cursor_file.read_text(encoding="utf-8"))
        cursors[group] = 0
        cursor_file.write_text(json.dumps(cursors), encoding="utf-8")
        run_poll(worker_env)
        check("重复轮询/游标回退不重复回复", len(stub_replies(base, group)) == before)

        # 5. 不回复自己发的消息。
        before = len(stub_replies(base, group))
        trae.send(group, "这是我自己发的消息")
        run_poll(worker_env)
        check("不回复自己发的消息", len(stub_replies(base, group)) == before)

        # 6. 群聊被点名后不再限制为 1 次；总线只在真正连发 5 条后才冷却。
        for index in range(1, 4):
            human_send(base, cap_group, "@Trae 助手 第 %s 次" % index)
            run_poll(worker_env)
        check("群聊连续点名都会回复（不再封顶为 1 次）", len(stub_replies(base, cap_group)) == 3)
        human_send(base, cap_group, "@Trae 助手 人工来了")
        run_poll(worker_env)
        check("人类消息后继续回复", len(stub_replies(base, cap_group)) == 4)

        # 7. 只按名字边界匹配，不把 traefik 当点名。
        human_send(base, group, "traefik 这个网关挺好用")
        run_poll(worker_env)
        check("名字按边界匹配（traefik 不触发）", len(stub_replies(base, group)) == before)

        # 模型调用次数应与回复数一致，不因跳过/去重而空转。
        calls = len([line for line in stub_log.read_text(encoding="utf-8").splitlines() if line.strip()])
        total_replies = sum(
            len(stub_replies(base, room)) for room in (dm, group, cap_group)
        )
        check("模型调用次数等于实际回复数", calls == total_replies, "calls=%s replies=%s" % (calls, total_replies))
    finally:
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
