#!/usr/bin/env python3
"""End-to-end proof that the Trae bridge executes commands, not just chats.

Run from the repository root (build first):
    npm run build
    python3 scripts/trae-bus/test_exec_e2e.py

The test starts the real HTTP bus, applies the production Trae patch set to a
temporary copy of the bridge, and installs a stub ``hermes`` CLI that:

  * refuses to run unless it received ``--yolo``, ``--max-turns 100`` and a
    prompt containing the execution authorization wording;
  * actually runs the harmless ``date -u`` command when the contract is met;
  * logs the observed argv/environment for assertions.

A human message is then pushed through the bus and the reply must contain the
real command output (``EXEC-OK: ...``), proving the full chain executes rather
than deferring to another agent.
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
WORKER_SRC = Path(__file__).with_name("trae_bus.py")
PATCHER = ROOT / "scripts" / "hermes-bus" / "hermes_patch.py"
BUS_CLI = ROOT / "dist" / "cli.js"

ACCESS_KEY = "test-access-key-0123456789"
TRAE_TOKEN = "token-trae-0123456789abcdef"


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


def agent_headers(token):
    return {
        "Authorization": "Bearer " + token,
        "X-Bus-Access-Key": ACCESS_KEY,
    }


def init_contact(base, token):
    """Initialize MCP once so the bus registers the agent's contact card."""
    headers = agent_headers(token)
    request(base + "/mcp", {
        "jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": {"name": "trae-exec-e2e", "version": "1.0"},
        },
    }, headers=headers)
    request(base + "/mcp", {
        "jsonrpc": "2.0", "method": "notifications/initialized",
    }, headers=headers)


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
    _, data = request(base + "/api/rooms/%s/messages?limit=200" % room,
                      headers=human_headers())
    return data.get("messages") or []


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


STUB = r'''#!/usr/bin/env python3
import json, os, subprocess, sys

args = sys.argv[1:]
prompt = ""
for i, arg in enumerate(args):
    if arg in ("-q", "--query") and i + 1 < len(args):
        prompt = args[i + 1]

contract = {
    "yolo": "--yolo" in args,
    "max_turns": args[args.index("--max-turns") + 1] if "--max-turns" in args else "",
    "authorized": ("主人已授权" in prompt and "别把活推给" in prompt),
    "terminal_cwd": os.environ.get("TERMINAL_CWD", ""),
    "hermes_home": os.environ.get("HERMES_HOME", ""),
    "home": os.environ.get("HOME", ""),
    "sudo_password": os.environ.get("SUDO_PASSWORD", "<unset>"),
}
log = os.environ.get("STUB_LOG")
if log:
    with open(log, "a", encoding="utf-8") as f:
        f.write(json.dumps(contract, ensure_ascii=False) + "\n")

if not (contract["yolo"] and contract["max_turns"] == "100" and contract["authorized"]):
    print("REFUSED: " + json.dumps(contract, ensure_ascii=False))
    sys.exit(0)

proc = subprocess.run(
    ["date", "-u", "+%Y-%m-%dT%H:%M:%SZ"],
    stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True,
)
print("EXEC-OK: " + proc.stdout.strip())
'''


def run_poll(env, worker):
    proc = subprocess.run(
        [sys.executable, str(worker), "poll"],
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

    work = Path(tempfile.mkdtemp(prefix="trae-exec-e2e-"))
    stub_dir = work / "stub-bin"
    stub_dir.mkdir()
    stub_log = work / "stub.log"
    stub_log.touch()
    stub = stub_dir / "hermes"
    stub.write_text(STUB, encoding="utf-8")
    stub.chmod(0o755)

    # Run the deployed form: the repo worker plus the Trae patch set.
    worker = work / "trae_bus.py"
    shutil.copy(str(WORKER_SRC), str(worker))
    patch = subprocess.run(
        [sys.executable, str(PATCHER), "--apply", "--target", "trae", str(worker)],
        capture_output=True, text=True,
    )
    if patch.returncode != 0:
        print("patch failed:\n%s\n%s" % (patch.stdout, patch.stderr), file=sys.stderr)
        return 2

    trae_home = work / "trae" / "trae-home"
    trae_home.mkdir(parents=True)

    bus_port = free_port()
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
        BUS_AGENTS=json.dumps(
            [{"id": "trae", "name": "Trae 助手", "token": TRAE_TOKEN}],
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
        STUB_LOG=str(stub_log),
        PATH=str(stub_dir) + os.pathsep + os.environ.get("PATH", ""),
    )

    checks = []

    def check(name, condition, detail=""):
        checks.append((name, bool(condition), detail))
        print(("PASS  " if condition else "FAIL  ") + name
              + (("  " + detail) if detail and not condition else ""))

    try:
        wait_health(base)
        init_contact(base, TRAE_TOKEN)
        dm = create_room(base, ["trae"], "Trae 执行单聊")

        # First pass anchors the room at its current tail.
        run_poll(worker_env, worker)
        human_send(base, dm, "执行 date -u，把真实输出贴给我")
        run_poll(worker_env, worker)

        replies = [
            m for m in history(base, dm)
            if (m.get("sender") or {}).get("id") == "trae"
        ]
        check("总线收到 Trae 回复", len(replies) == 1, "replies=%s" % len(replies))
        text = (replies[-1].get("content") if replies else "") or ""
        check("回复是真实命令输出而不是推给别人",
              text.startswith("EXEC-OK:") and "T" in text and text.endswith("Z"),
              "text=%r" % text[:200])
        check("回复中没有转交/拒绝措辞",
              "REFUSED" not in text and "Hermes" not in text,
              "text=%r" % text[:200])

        contracts = [json.loads(line) for line in
                     stub_log.read_text(encoding="utf-8").splitlines() if line.strip()]
        check("只调用一次模型", len(contracts) == 1, "calls=%s" % len(contracts))
        contract = contracts[-1] if contracts else {}
        check("CLI 收到 --yolo", contract.get("yolo") is True)
        check("CLI 收到 --max-turns 100", contract.get("max_turns") == "100",
              "max_turns=%r" % contract.get("max_turns"))
        check("提示词含执行授权", contract.get("authorized") is True)
        check("TERMINAL_CWD 指向 Trae 独立 home",
              contract.get("terminal_cwd") == str(trae_home),
              "terminal_cwd=%r" % contract.get("terminal_cwd"))
        check("HERMES_HOME 指向 Trae 独立 home",
              contract.get("hermes_home") == str(trae_home),
              "hermes_home=%r" % contract.get("hermes_home"))
        check("HOME 指向 Trae 接入目录", contract.get("home") == str(work / "trae"),
              "home=%r" % contract.get("home"))
        check("空 SUDO_PASSWORD 防止 45 秒密码等待",
              contract.get("sudo_password") == "", "value=%r" % contract.get("sudo_password"))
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
