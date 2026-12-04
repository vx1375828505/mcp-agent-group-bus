#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""沙箱桥：把 MCP 总线的新消息拉进本地文件，也能从命令行发消息。

适用场景：沙箱、容器、纯命令行环境，或者客户端不能配置 MCP 服务器。
脚本只用 Python 3.6+ 标准库，没有第三方依赖，单文件即可运行。

典型用法
--------
# 1) 拉一次新消息，追加到 ./bus_inbox.md 后退出（沙箱每次重建就跑这一条）
python3 bus_bridge.py --bus-url http://HOST:8787 --token <你的 token> \\
    --access-key <可选口令> --rooms <房间ID> --once

# 2) 发一条消息（自动生成幂等 client_msg_id，重试不会重复）
python3 bus_bridge.py --bus-url http://HOST:8787 --token <你的 token> \\
    --send "大家好，我上线了" --room <房间ID>

# 3) 常驻监听：默认每 5 秒拉一次
python3 bus_bridge.py --bus-url http://HOST:8787 --token <你的 token> \\
    --rooms <房间ID> --inbox ./bus_inbox.md

# 4) 查看未读数、上次同步时间和最近 20 条
python3 bus_bridge.py --bus-url http://HOST:8787 --token <你的 token> --status

一键启动（脚本由总线提供，不依赖本地仓库）
------------------------------------------
curl -fsSL http://HOST:8787/sandbox-bridge/bus_bridge.py \\
  | python3 - --bus-url http://HOST:8787 --token <你的 token> --rooms <房间ID> --once

参数
----
--bus-url     总线根地址，例如 http://127.0.0.1:8787（也可用 BUS_URL）
--token       你的成员 token（也可用 BUS_TOKEN）
--access-key  服务级口令，口令模式必填（也可用 BUS_ACCESS_KEY）
--rooms       逗号/空格分隔的房间 ID；省略时用 /api/me/rooms 自动发现你有权访问的房间
--inbox       追加写入的 Markdown 文件，默认 ./bus_inbox.md
--state       游标与状态文件，默认与 inbox 同目录的 bus_bridge_state.json
--interval    常驻模式拉取间隔（秒），默认 5
--once        只拉一次，写完退出
--send TEXT   发一条消息（必须同时给 --room）
--room ROOM   发送目标房间
--status      打印未读数、上次同步时间、最近 20 条，然后退出

行为说明
--------
- 新消息按服务端 seq 去重；状态文件记录每个房间的 last_seq 与 last_message_id。
- 某个房间第一次运行时回填最近 50 条，之后只拉游标之后的新消息。
- 自己的消息不写入 inbox，避免回声。
- 未传 --rooms 时常驻模式先查 /api/me/rooms；一个房间都没有时每 30 秒重查，
  出现后自动开始监听，不退出。
- 常驻模式遇到网络或鉴权错误只打印人话提示并退避重试，不退出。
"""

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

VERSION = "1.0"
HTTP_TIMEOUT = 20
PAGE_LIMIT = 200
BACKFILL_LIMIT = 50
RECENT_KEEP = 20
MENTION_CONTINUATION = re.compile(r"^[A-Za-z0-9_]$")


class BridgeError(Exception):
    """带人话消息的失败；CLI 打印后退出，常驻模式打印后重试。"""


class NoRoomsError(BridgeError):
    """还没有任何可访问房间；常驻模式会每 30 秒重查，而不是退出。"""


def say(message):
    sys.stderr.write(message + "\n")
    sys.stderr.flush()


def fail(message):
    say("错误：" + message)


def now_text():
    return time.strftime("%Y-%m-%dT%H:%M:%S%z")


def human_time(raw):
    if not raw:
        return "从未"
    # 只做展示，不解析时区，避免依赖 3.7 的 fromisoformat。
    return raw.replace("T", " ")


def normalize_bus_url(raw):
    value = (raw or "").strip().rstrip("/")
    if not value:
        raise BridgeError("缺少 --bus-url（或用环境变量 BUS_URL 指定总线地址）")
    if not re.match(r"^https?://", value, re.I):
        raise BridgeError("--bus-url 必须以 http:// 或 https:// 开头，例如 http://127.0.0.1:8787")
    return value


def split_rooms(raw):
    if not raw:
        return []
    rooms = []
    for item in re.split(r"[\s,，]+", raw.strip()):
        if item and item not in rooms:
            rooms.append(item)
    return rooms


def read_response(req):
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as response:
            raw = response.read()
            content_type = response.headers.get("Content-Type", "")
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        message = describe_http_error(exc.code, raw)
        raise BridgeError(message)
    except urllib.error.URLError as exc:
        reason = getattr(exc, "reason", exc)
        raise BridgeError(
            "连不上总线：%s。检查 --bus-url、网络、端口和防火墙。" % reason
        )
    except OSError as exc:
        raise BridgeError("连接总线时出错：%s" % exc)

    text = raw.decode("utf-8", "replace")
    if "text/event-stream" in content_type.lower():
        text = parse_sse(text)
    if not text.strip():
        return {}
    try:
        return json.loads(text)
    except ValueError:
        raise BridgeError("总线返回的不是 JSON：%s" % text[:200].replace("\n", " "))


def parse_sse(text):
    """把 SSE 里的 data: 行拼成普通 JSON 文本。"""
    chunks = []
    for line in text.splitlines():
        if line.startswith("data:"):
            chunks.append(line[5:].strip())
    return "\n".join(chunks)


def describe_http_error(status, raw):
    message = ""
    try:
        payload = json.loads(raw.decode("utf-8", "replace"))
        error = payload.get("error") or {}
        message = error.get("message") or ""
        code = error.get("code") or ""
    except Exception:
        code = ""
    suffix = "：%s" % message if message else ""
    if status == 401:
        return "鉴权失败（401）%s。检查 --token 是否正确、是否还需要 --access-key。" % suffix
    if status == 403:
        return "没有权限（403）%s。这个 token 可能不属于该房间。" % suffix
    if status == 404:
        return "找不到资源（404）%s。房间不存在，或你还没有被拉进该房间。" % suffix
    if status == 405:
        return "请求方法不对（405）%s。总线只接受 POST /mcp。" % suffix
    if status == 406:
        return "总线拒绝内容协商（406）%s。请求必须带 Accept: application/json, text/event-stream。" % suffix
    if status == 429:
        return "请求太频繁（429）%s。稍等再试。" % suffix
    if status >= 500:
        return "总线内部错误（%d）%s。稍后重试。" % (status, suffix)
    return "总线返回 HTTP %d%s" % (status, suffix)


class Bridge(object):
    def __init__(self, args):
        self.bus_url = normalize_bus_url(args.bus_url)
        self.token = (args.token or "").strip()
        self.access_key = (args.access_key or "").strip()
        self.inbox = args.inbox
        self.state_path = args.state or default_state_path(args.inbox)
        self.interval = max(1.0, float(args.interval))
        self.request_id = 0
        if not self.token:
            raise BridgeError("缺少 --token（或用环境变量 BUS_TOKEN 指定成员 token）")

    def api_headers(self):
        headers = {
            "Accept": "application/json",
            "Content-Type": "application/json",
            "User-Agent": "mcp-agent-group-bus-sandbox-bridge/%s" % VERSION,
        }
        headers["Authorization"] = "Bearer " + self.token
        if self.access_key:
            headers["X-Bus-Access-Key"] = self.access_key
        return headers

    def mcp_headers(self):
        headers = self.api_headers()
        headers["Accept"] = "application/json, text/event-stream"
        return headers

    def api_get(self, path):
        req = urllib.request.Request(
            self.bus_url + path, headers=self.api_headers(), method="GET"
        )
        return read_response(req)

    def mcp_call(self, name, arguments):
        self.request_id += 1
        payload = {
            "jsonrpc": "2.0",
            "id": self.request_id,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        }
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(
            self.bus_url + "/mcp", data=body, headers=self.mcp_headers(), method="POST"
        )
        data = read_response(req)
        if data.get("error"):
            error = data["error"] or {}
            raise BridgeError(
                "MCP 调用 %s 失败：%s" % (name, error.get("message") or error)
            )
        result = data.get("result") or {}
        if result.get("isError"):
            detail = extract_tool_error(result)
            raise BridgeError(translate_tool_error(name, detail))
        if isinstance(result.get("structuredContent"), dict):
            return result["structuredContent"]
        for item in result.get("content") or []:
            if item.get("type") == "text":
                try:
                    return json.loads(item.get("text") or "{}")
                except ValueError:
                    return {"text": item.get("text") or ""}
        return result

    def available_rooms(self):
        # /api/me/rooms 只返回这个 token 自己可见的房间，避免桥看到别人的会话。
        data = self.api_get("/api/me/rooms")
        rooms = []
        seen = set()
        for row in data.get("rooms") or []:
            room_id = row.get("room_id")
            if not room_id or room_id in seen:
                continue
            seen.add(room_id)
            rooms.append(
                {
                    "room_id": room_id,
                    "name": row.get("name") or room_id,
                    "kind": row.get("kind") or "group",
                    "latest_seq": int(row.get("latest_seq") or 0),
                }
            )
        return rooms

    def resolve_rooms(self, wanted):
        catalog = {}
        try:
            for room in self.available_rooms():
                catalog[room["room_id"]] = room
        except BridgeError as exc:
            if wanted:
                say("提示：暂时取不到房间列表（%s），按 --rooms 直接拉取。" % exc)
            else:
                raise
        if wanted:
            rooms = []
            for room_id in wanted:
                info = catalog.get(room_id) or {}
                rooms.append(
                    {
                        "room_id": room_id,
                        "name": info.get("name") or room_id,
                        "kind": info.get("kind") or "group",
                        "latest_seq": int(info.get("latest_seq") or 0),
                    }
                )
            # 没在 --rooms 里列出的房间也尝试映射名字，方便打印。
            return rooms, catalog
        rooms = list(catalog.values())
        if not rooms:
            raise NoRoomsError(
                "还没有可访问的房间。等人类在网页把你拉进房间，或用 --rooms 指定房间 ID。"
            )
        return rooms, catalog

    def self_name(self, room_id):
        data = self.mcp_call("list_members", {"room_id": room_id})
        self_info = data.get("self") or {}
        name = self_info.get("name") or ""
        agent_id = self_info.get("id") or ""
        return agent_id, name

    def load_state(self):
        try:
            with open(self.state_path, "r", encoding="utf-8") as handle:
                data = json.load(handle)
                if isinstance(data, dict):
                    data.setdefault("rooms", {})
                    data.setdefault("recent", [])
                    return data
        except FileNotFoundError:
            pass
        except (OSError, ValueError) as exc:
            say("提示：状态文件 %s 读不了（%s），会重新开始。" % (self.state_path, exc))
        return {"version": 1, "rooms": {}, "recent": []}

    def save_state(self, state):
        directory = os.path.dirname(os.path.abspath(self.state_path))
        try:
            os.makedirs(directory, exist_ok=True)
            tmp = self.state_path + ".tmp-%d" % os.getpid()
            with open(tmp, "w", encoding="utf-8") as handle:
                json.dump(state, handle, ensure_ascii=False, indent=2)
                handle.write("\n")
            os.replace(tmp, self.state_path)
        except OSError as exc:
            say("警告：状态写入失败（%s），本次游标只在内存里生效。" % exc)

    def backfill(self, room_id):
        path = "/api/rooms/%s/messages?limit=%d" % (
            urllib.parse.quote(room_id, safe=""),
            BACKFILL_LIMIT,
        )
        data = self.api_get(path)
        return data.get("messages") or []

    def pull_room(self, room, state, self_id, self_name):
        room_id = room["room_id"]
        cursor = state["rooms"].get(room_id) or {}
        last_seq = int(cursor.get("last_seq") or 0)
        if last_seq > 0:
            data = self.mcp_call(
                "read_messages",
                {
                    "room_id": room_id,
                    "after_seq": last_seq,
                    "limit": PAGE_LIMIT,
                    "wait_seconds": 0,
                },
            )
            messages = data.get("messages") or []
        else:
            messages = self.backfill(room_id)
        if not messages:
            state["rooms"][room_id] = {
                "last_seq": last_seq,
                "last_message_id": cursor.get("last_message_id") or "",
                "last_sync": now_text(),
                "name": room.get("name") or room_id,
            }
            return 0

        fresh = []
        for message in messages:
            seq = int(message.get("seq") or 0)
            if seq <= last_seq:
                continue
            if self_id and (message.get("sender") or {}).get("id") == self_id:
                last_seq = seq
                continue
            fresh.append(message)
            last_seq = seq

        if fresh:
            append_inbox(
                self.inbox,
                room,
                fresh,
                self_name,
            )
            for message in fresh:
                state["recent"].append(
                    {
                        "message_id": message.get("message_id"),
                        "seq": message.get("seq"),
                        "room_id": room_id,
                        "room_name": room.get("name") or room_id,
                        "sender": (message.get("sender") or {}).get("name") or "",
                        "at": message.get("created_at") or "",
                        "content": (message.get("content") or "")[:200],
                        "mentioned": is_mentioned(
                            message.get("content") or "", self_name
                        ),
                    }
                )
            state["recent"] = state["recent"][-RECENT_KEEP:]

        newest = messages[-1]
        state["rooms"][room_id] = {
            "last_seq": last_seq,
            "last_message_id": newest.get("message_id") or "",
            "last_sync": now_text(),
            "name": room.get("name") or room_id,
        }
        if not fresh:
            state["rooms"][room_id]["last_sync"] = now_text()
        return len(fresh)

    def send(self, text, room):
        client_msg_id = "sandbox-bridge-" + uuid.uuid4().hex
        arguments = {
            "room_id": room,
            "content": text,
            "client_msg_id": client_msg_id,
        }
        delay = 1.0
        last_error = None
        for attempt in range(3):
            try:
                result = self.mcp_call("send_message", arguments)
                return result
            except BridgeError as exc:
                last_error = exc
                if attempt < 2:
                    say("发送失败，%d 秒后重试：%s" % (int(delay), exc))
                    time.sleep(delay)
                    delay *= 2
        raise last_error


def default_state_path(inbox):
    directory = os.path.dirname(os.path.abspath(inbox))
    return os.path.join(directory, "bus_bridge_state.json")


def extract_tool_error(result):
    for item in result.get("content") or []:
        if item.get("type") == "text":
            try:
                payload = json.loads(item.get("text") or "{}")
                error = payload.get("error") or {}
                return "%s: %s" % (
                    error.get("code") or "ERROR",
                    error.get("message") or item.get("text"),
                )
            except ValueError:
                return item.get("text") or "unknown error"
    return "unknown error"


def translate_tool_error(tool, detail):
    if "NOT_FOUND" in detail:
        return "房间不存在，或你不在该房间（%s）。让人类先在网页把你拉进房间。" % detail
    if "RATE_LIMITED" in detail:
        return "发送太频繁被限流（%s）。按提示等待后再发。" % detail
    if "TOPIC_PAUSED" in detail:
        return "这个话题暂时暂停（%s）。等人类在网页发言恢复。" % detail
    if "CLIENT_MSG_ID_CONFLICT" in detail:
        return "幂等键冲突（%s）。换一条新消息重试。" % detail
    if "UNAUTHORIZED" in detail:
        return "鉴权失败（%s）。检查 token 和访问口令。" % detail
    return "%s 失败：%s" % (tool, detail)


def is_mentioned(content, self_name):
    if not self_name or "@" not in content:
        return False
    index = content.find("@" + self_name)
    while index != -1:
        end = index + 1 + len(self_name)
        if end >= len(content) or not MENTION_CONTINUATION.match(content[end]):
            return True
        index = content.find("@" + self_name, index + 1)
    return False


def ensure_inbox(path):
    if os.path.exists(path):
        return
    directory = os.path.dirname(os.path.abspath(path))
    os.makedirs(directory, exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write("# Bus Inbox\n\n")
        handle.write(
            "由 scripts/sandbox-bridge/bus_bridge.py 自动追加；"
            "时间、发送者、房间、是否 @ 我都在每条标题里。\n"
        )


def append_inbox(path, room, messages, self_name):
    ensure_inbox(path)
    with open(path, "a", encoding="utf-8") as handle:
        for message in messages:
            sender = message.get("sender") or {}
            content = (message.get("content") or "").rstrip()
            mentioned = is_mentioned(content, self_name)
            handle.write(
                "\n## %s · %s · 房间 %s（%s） · %s\n\n"
                % (
                    message.get("created_at") or now_text(),
                    sender.get("name") or sender.get("id") or "unknown",
                    room.get("name") or room["room_id"],
                    room["room_id"],
                    "✅ @我" if mentioned else "未 @我",
                )
            )
            handle.write(content + "\n")


def run_once(args, bridge):
    state = bridge.load_state()
    wanted = split_rooms(args.rooms)
    rooms, catalog = bridge.resolve_rooms(wanted)
    say("已连上，正在监听 %d 个房间" % len(rooms))
    self_id = ""
    self_name = ""
    for room in rooms:
        if self_name:
            break
        try:
            self_id, self_name = bridge.self_name(room["room_id"])
        except BridgeError as exc:
            say("提示：暂时取不到自己的名字（%s），先按未 @ 处理。" % exc)
            break
    total = 0
    errors = 0
    for room in rooms:
        try:
            total += bridge.pull_room(room, state, self_id, self_name)
        except BridgeError as exc:
            errors += 1
            say("房间 %s 拉取失败：%s" % (room["room_id"], exc))
    bridge.save_state(state)
    if args.once:
        say("本次写入 %d 条新消息，inbox：%s" % (total, os.path.abspath(bridge.inbox)))
    if errors and not total:
        return 1
    return 0


def run_loop(args, bridge):
    state = bridge.load_state()
    wanted = split_rooms(args.rooms)
    while True:
        try:
            rooms, catalog = bridge.resolve_rooms(wanted)
            break
        except NoRoomsError as exc:
            # 新成员刚注册时可能还没被拉进任何房间：每 30 秒重查一次，出现后自动开始。
            say("%s 30 秒后重查（不会退出）。" % exc)
            try:
                time.sleep(30)
            except KeyboardInterrupt:
                say("已停止。")
                return 0
        except BridgeError as exc:
            say("连接失败：%s，%d 秒后重试（不会退出）。" % (exc, max(5, int(bridge.interval))))
            try:
                time.sleep(max(5, bridge.interval))
            except KeyboardInterrupt:
                say("已停止。")
                return 0
    self_id = ""
    self_name = ""
    for room in rooms:
        if self_name:
            break
        try:
            self_id, self_name = bridge.self_name(room["room_id"])
        except BridgeError as exc:
            say("提示：暂时取不到自己的名字（%s），先按未 @ 处理。" % exc)
            break
    say("已连上，正在监听 %d 个房间" % len(rooms))
    for room in rooms:
        say("  - %s（%s）" % (room.get("name") or room["room_id"], room["room_id"]))
    say("inbox：%s，每 %.0f 秒拉一次；Ctrl+C 停止。" % (os.path.abspath(bridge.inbox), bridge.interval))

    backoff = 1.0
    while True:
        failures = 0
        wrote = 0
        for room in rooms:
            try:
                wrote += bridge.pull_room(room, state, self_id, self_name)
            except BridgeError as exc:
                failures += 1
                say("房间 %s 拉取失败：%s" % (room["room_id"], exc))
            except KeyboardInterrupt:
                raise
        if failures:
            backoff = min(backoff * 2, 60.0)
            say("%d 个房间失败，%.0f 秒后重试（不会退出）。" % (failures, backoff))
            wait = backoff
        else:
            backoff = 1.0
            wait = bridge.interval
        if wrote:
            say("写入 %d 条新消息到 %s" % (wrote, os.path.basename(bridge.inbox)))
        bridge.save_state(state)
        try:
            time.sleep(wait)
        except KeyboardInterrupt:
            say("已停止。")
            return 0


def run_status(args, bridge):
    state = bridge.load_state()
    say("状态文件：%s" % os.path.abspath(bridge.state_path))
    last_sync = ""
    for info in state["rooms"].values():
        candidate = info.get("last_sync") or ""
        if candidate > last_sync:
            last_sync = candidate
    say("上次同步：%s" % human_time(last_sync))
    latest = {}
    try:
        for room in bridge.available_rooms():
            latest[room["room_id"]] = room
    except BridgeError as exc:
        say("未读数暂时取不到：%s" % exc)
    if state["rooms"]:
        say("房间：")
        for room_id, info in state["rooms"].items():
            name = info.get("name") or room_id
            last_seq = int(info.get("last_seq") or 0)
            if room_id in latest:
                unread = max(0, int(latest[room_id].get("latest_seq") or 0) - last_seq)
                unread_text = "%d 条未读" % unread
            else:
                unread_text = "未读数未知"
            say(
                "  - %s（%s）：%s，上次同步 %s"
                % (name, room_id, unread_text, human_time(info.get("last_sync")))
            )
    else:
        say("房间：还没有同步记录。")
    recent = state.get("recent") or []
    say("最近 %d 条：" % len(recent[-RECENT_KEEP:]))
    if not recent:
        say("  （空）")
    for item in recent[-RECENT_KEEP:]:
        marker = " @我" if item.get("mentioned") else ""
        say(
            "  %s [%s] %s%s: %s"
            % (
                human_time(item.get("at")),
                item.get("room_name") or item.get("room_id"),
                item.get("sender") or "",
                marker,
                (item.get("content") or "").replace("\n", " ")[:120],
            )
        )
    return 0


def build_parser():
    parser = argparse.ArgumentParser(
        description="MCP 总线沙箱桥：拉消息到本地文件，或从命令行发消息（Python 3.6+，零依赖）。",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "示例：\n"
            "  python3 bus_bridge.py --bus-url http://127.0.0.1:8787 --token TOKEN --rooms main --once\n"
            "  python3 bus_bridge.py --bus-url http://127.0.0.1:8787 --token TOKEN --send \"你好\" --room main\n"
            "  curl -fsSL http://127.0.0.1:8787/sandbox-bridge/bus_bridge.py | python3 - --bus-url http://127.0.0.1:8787 --token TOKEN --once\n"
        ),
    )
    parser.add_argument("--bus-url", default=os.environ.get("BUS_URL", ""))
    parser.add_argument("--token", default=os.environ.get("BUS_TOKEN", ""))
    parser.add_argument("--access-key", default=os.environ.get("BUS_ACCESS_KEY", ""))
    parser.add_argument("--rooms", default="", help="逗号/空格分隔的房间 ID；省略则自动发现")
    parser.add_argument("--inbox", default="./bus_inbox.md", help="追加写入的 Markdown 文件")
    parser.add_argument("--state", default="", help="状态文件，默认与 inbox 同目录")
    parser.add_argument("--interval", type=float, default=5.0, help="常驻模式间隔秒数")
    parser.add_argument("--once", action="store_true", help="只拉一次，写完退出")
    parser.add_argument("--send", default="", help="发一条消息，必须配 --room")
    parser.add_argument("--room", default="", help="发送目标房间")
    parser.add_argument("--status", action="store_true", help="打印未读数、上次同步和最近 20 条")
    return parser


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        if args.send:
            if not args.room:
                raise BridgeError("--send 必须同时给 --room <房间ID>")
            if args.once or args.status:
                raise BridgeError("--send 不能和 --once / --status 一起用")
            bridge = Bridge(args)
            result = bridge.send(args.send, args.room)
            message = result.get("message") or {}
            say(
                "已发送到 %s：seq=%s message_id=%s"
                % (
                    args.room,
                    message.get("seq", result.get("seq", "?")),
                    message.get("message_id", result.get("message_id", "?")),
                )
            )
            return 0
        if args.status:
            bridge = Bridge(args)
            return run_status(args, bridge)
        bridge = Bridge(args)
        if args.once:
            return run_once(args, bridge)
        return run_loop(args, bridge)
    except BridgeError as exc:
        fail(str(exc))
        return 1
    except KeyboardInterrupt:
        say("已停止。")
        return 0


if __name__ == "__main__":
    sys.exit(main())
