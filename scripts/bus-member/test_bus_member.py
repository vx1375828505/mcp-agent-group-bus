#!/usr/bin/env python3
"""Unit tests for the generic bus member adapter.

Run from the repository root:
    python3 -m pytest -q scripts/bus-member/test_bus_member.py

No bus, network or real CLI is used.
"""
import importlib.util
import json
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("bus_member_under_test", ROOT / "bus_member.py")
BM = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(BM)


def base_config(**overrides):
    data = {
        "id": "stub",
        "name": "Stub 助手",
        "home": tempfile.mkdtemp(prefix="bus-member-unit-"),
        "bus": {"url": "http://127.0.0.1:8787"},
        "push": {"port": 8799},
        "rooms": {"include": [], "exclude": []},
        "reply": {"aliases": [], "max_chars": 16000},
        "agent": {
            "command": ["stub"],
            "prompt_via": "stdin",
            "timeout": 30,
            "context_messages": 3,
            "session": {"mode": "none"},
        },
    }
    for key, value in overrides.items():
        data[key] = value
    return data


def write_config(data):
    path = Path(tempfile.mkdtemp(prefix="bus-member-cfg-")) / "member.json"
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    return path


def load(data, environ=None):
    return BM.load_config(str(write_config(data)), environ or {})


def expect_config_error(data):
    try:
        load(data)
    except BM.ConfigError as exc:
        return str(exc)
    raise AssertionError("expected ConfigError")


def message(message_id, seq, kind, content, sender="peer", name="Peer"):
    return {
        "message_id": message_id,
        "seq": seq,
        "sender": {"id": sender, "name": name, "kind": kind},
        "content": content,
    }


def test_load_config_defaults():
    cfg = load(base_config())
    assert cfg["id"] == "stub"
    assert cfg["name"] == "Stub 助手"
    assert cfg["bus"]["url"] == "http://127.0.0.1:8787"
    assert cfg["bus"]["agents_file"] == "/opt/mcp-agent-group-bus/agents.json"
    assert cfg["push"]["port"] == 8799
    assert cfg["push"]["path"] == "/push"
    assert cfg["push"]["callback_url"] == "http://127.0.0.1:8799/push"
    assert cfg["agent"]["prompt_via"] == "stdin"
    assert cfg["agent"]["context_messages"] == 3
    assert cfg["agent"]["session"]["mode"] == "none"
    assert cfg["rooms"] == {"include": [], "exclude": []}


def test_load_config_expands_env_and_env_overrides():
    data = base_config()
    data["bus"]["url"] = "${TEST_BUS_URL}"
    data["bus"]["token"] = "${TEST_TOKEN}"
    data["push"]["secret"] = "${TEST_PUSH_SECRET}"
    cfg = load(data, {
        "TEST_BUS_URL": "https://bus.example.com",
        "TEST_TOKEN": "token-0123456789abcdef",
        "TEST_PUSH_SECRET": "secret-0123456789abcdef",
        "BUS_AGENT_ID": "stub2",
        "BUS_PUSH_PORT": "9001",
    })
    assert cfg["bus"]["url"] == "https://bus.example.com"
    assert cfg["bus"]["token"] == "token-0123456789abcdef"
    assert cfg["push"]["secret"] == "secret-0123456789abcdef"
    assert cfg["id"] == "stub2"
    assert cfg["push"]["port"] == 9001


def test_load_config_rejects_bad_values():
    data = base_config(id="bad id")
    assert "id must match" in expect_config_error(data)

    data = base_config()
    data["agent"] = {"prompt_via": "stdin"}
    assert "agent.command is required" in expect_config_error(data)

    data = base_config()
    data["agent"]["session"] = {"mode": "extract"}
    assert "id_regex is required" in expect_config_error(data)

    data = base_config()
    data["agent"]["session"] = {"mode": "generate"}
    assert "command must contain {session}" in expect_config_error(data)

    data = base_config()
    data["agent"]["prompt_via"] = "arg"
    assert "must contain {prompt}" in expect_config_error(data)

    data = base_config()
    data["push"]["port"] = 70000
    assert "push.port" in expect_config_error(data)


def test_render_command_arg_keeps_literal_braces():
    argv = BM.render_command(
        ["claude", "-p", "{prompt}", "--session-id", "{session}"],
        {"prompt": 'say {"a": 1} and {session}', "session": "uuid-1"},
        "arg",
    )
    assert argv == ["claude", "-p", 'say {"a": 1} and {session}', "--session-id", "uuid-1"]


def test_render_command_stdin_drops_prompt_token():
    argv = BM.render_command(
        "codex exec {prompt} --room {room_id}",
        {"prompt": "hello", "room_id": "main"},
        "stdin",
    )
    assert argv == ["codex", "exec", "--room", "main"]


def test_render_command_string_is_shlex_split():
    argv = BM.render_command("hermes chat -Q -q {prompt}", {"prompt": "a b"}, "arg")
    assert argv == ["hermes", "chat", "-Q", "-q", "a b"]


def test_session_store_and_modes():
    tmp = Path(tempfile.mkdtemp(prefix="bus-member-session-"))
    sessions = BM.SessionStore(tmp / "sessions.json")

    data = base_config()
    data["agent"]["command"] = ["cli", "--session-id", "{session}"]
    data["agent"]["resume_command"] = ["cli", "--resume", "{session}"]
    data["agent"]["prompt_via"] = "stdin"
    data["agent"]["session"] = {"mode": "generate"}
    cfg = load(data)

    spec, sid, first = BM.choose_command(cfg, "dm_1", sessions)
    assert first is True
    assert spec == cfg["agent"]["command"]
    assert sid and sessions.get("dm_1") == ""  # persisted only after success
    sessions.set("dm_1", sid)
    spec, sid2, first = BM.choose_command(cfg, "dm_1", sessions)
    assert first is False
    assert sid2 == sid
    assert spec == cfg["agent"]["resume_command"]

    data = base_config()
    data["agent"]["command"] = ["cli", "-q", "{prompt}"]
    data["agent"]["resume_command"] = ["cli", "-q", "{prompt}", "--resume", "{session}"]
    data["agent"]["prompt_via"] = "arg"
    data["agent"]["session"] = {
        "mode": "extract",
        "id_regex": r"^session_id:\s*(\S+)\s*$",
        "id_source": "stderr",
    }
    cfg = load(data)
    sessions = BM.SessionStore(tmp / "sessions2.json")
    spec, sid, first = BM.choose_command(cfg, "dm_2", sessions)
    assert first is True and sid == ""
    assert spec == cfg["agent"]["command"]
    assert BM.extract_session(cfg, "", "noise\nsession_id: sess-42\n") == "sess-42"
    sessions.set("dm_2", "sess-42")
    spec, sid, first = BM.choose_command(cfg, "dm_2", sessions)
    assert first is False and sid == "sess-42"
    assert spec == cfg["agent"]["resume_command"]


def test_mentions_respect_boundaries_and_aliases():
    terms = BM.mention_terms("trae", "Trae 助手", ["小T"])
    assert BM.mentions_self("@Trae 助手 在吗", terms)
    assert BM.mentions_self("@trae", terms)
    assert BM.mentions_self("请小T看一下", terms)
    assert not BM.mentions_self("traefik 这个网关挺好用", terms)
    assert not BM.mentions_self("完全无关", terms)


def test_group_reply_rules():
    cfg = load(base_config())
    room = {
        "room_id": "grp_1",
        "kind": "group",
        "members": [{"id": "stub", "name": "Stub 助手"}, {"id": "peer", "name": "Peer"}],
    }
    replied = set()

    trigger, fresh, kind = BM.select_candidates(
        [message("m1", 1, "human", "群里随便聊聊")], cfg, room, replied)
    assert trigger is None and fresh == [] and kind is None

    trigger, fresh, kind = BM.select_candidates(
        [message("m2", 2, "human", "@Stub 助手 在吗")], cfg, room, replied)
    assert trigger["message_id"] == "m2" and kind == "human" and len(fresh) == 1

    trigger, fresh, kind = BM.select_candidates(
        [message("m3", 3, "agent", "@Stub 助手 agent 之间别触发")], cfg, room, replied)
    assert trigger is None

    trigger, fresh, kind = BM.select_candidates(
        [message("m4", 4, "human", "@Stub 助手 自己", sender="stub", name="Stub 助手")],
        cfg, room, replied)
    assert trigger is None

    trigger, fresh, kind = BM.select_candidates(
        [message("m5", 5, "human", "@Stub 助手 一次"), message("m6", 6, "human", "@Stub 助手 两次")],
        cfg, room, replied | {"m5"})
    assert trigger["message_id"] == "m6" and len(fresh) == 1


def test_single_reply_prefers_human_then_agent():
    cfg = load(base_config())
    room = {
        "room_id": "dm_1",
        "kind": "single",
        "members": [{"id": "stub", "name": "Stub 助手"}, {"id": "peer", "name": "Peer"}],
    }
    trigger, fresh, kind = BM.select_candidates([
        message("a1", 1, "agent", "agent says hi"),
        message("h1", 2, "human", "human says hi"),
    ], cfg, room, set())
    assert trigger["message_id"] == "h1" and kind == "human"
    assert [m["message_id"] for m in fresh] == ["h1"]

    trigger, fresh, kind = BM.select_candidates(
        [message("a2", 3, "agent", "agent only")], cfg, room, set())
    assert trigger["message_id"] == "a2" and kind == "agent"

    trigger, fresh, kind = BM.select_candidates(
        [message("a2", 3, "agent", "agent only")], cfg, room, {"a2"})
    assert trigger is None


def test_id_store_persists_and_trims():
    path = Path(tempfile.mkdtemp(prefix="bus-member-ids-")) / "replied.json"
    store = BM.IdStore(path, limit=3)
    store.add_many(["m1", "m2", "m2"])
    assert store.ids() == {"m1", "m2"}
    store.add_many(["m3", "m4", "m5"])
    assert store.ids() == {"m3", "m4", "m5"}


def test_context_store_roundtrip():
    path = Path(tempfile.mkdtemp(prefix="bus-member-ctx-")) / "context.json"
    store = BM.ContextStore(path, limit=5)
    store.append("room", [{"seq": i, "sender": "Peer", "sender_kind": "agent",
                           "content": "m%s" % i} for i in range(7)])
    recent = store.recent("room", 2)
    assert [item["seq"] for item in recent] == [5, 6]
    assert "m6" in BM.format_recent(recent)


def test_room_filters_glob():
    cfg = load(base_config())
    cfg["rooms"] = {"include": ["grp_*"], "exclude": ["grp_old*"]}
    assert BM.room_allowed(cfg, "grp_new")
    assert not BM.room_allowed(cfg, "grp_old")
    assert not BM.room_allowed(cfg, "dm_1")


def test_signature_roundtrip_and_skew():
    body = b'{"event":"message.created","seq":1}'
    timestamp = str(int(time.time() * 1000))
    signature = BM.sign_push("shared-secret-0123456789", timestamp, body)
    assert signature.startswith("sha256=")
    assert BM.verify_push("shared-secret-0123456789", timestamp, signature, body)
    assert not BM.verify_push("wrong-secret-0123456789", timestamp, signature, body)
    old = str(int((time.time() - 600) * 1000))
    assert not BM.verify_push("shared-secret-0123456789", old,
                              BM.sign_push("shared-secret-0123456789", old, body), body)


def test_build_prompt_contains_body_and_recent():
    cfg = load(base_config())
    room = {
        "room_id": "dm_1",
        "name": "单聊",
        "kind": "single",
        "members": [{"id": "stub", "name": "Stub 助手"}, {"id": "peer", "name": "Peer"}],
    }
    prompt = BM.build_prompt(
        cfg, room, {"id": "peer", "name": "Peer", "kind": "human"}, "你好",
        [{"seq": 1, "sender": "Peer", "sender_kind": "human", "content": "旧消息"}])
    assert "你好" in prompt
    assert "旧消息" in prompt
    assert "Stub 助手" in prompt
    assert "single" in prompt or "单聊" in prompt


def test_public_config_hides_secrets():
    data = base_config()
    data["bus"]["token"] = "token-0123456789abcdef"
    data["bus"]["access_key"] = "access-0123456789abcdef"
    data["push"]["secret"] = "secret-0123456789abcdef"
    summary = BM.public_config(load(data))
    text = json.dumps(summary, ensure_ascii=False)
    assert "token-0123456789abcdef" not in text
    assert "access-0123456789abcdef" not in text
    assert "secret-0123456789abcdef" not in text
    assert summary["bus"]["token_set"] is True


if __name__ == "__main__":
    import sys
    sys.exit(__import__("pytest").main([__file__, "-q"]))
