#!/usr/bin/env python3
"""Unit tests for the push protocol helpers in both bridge scripts.

Run from the repository root:
    python3 -m pytest -q scripts/test_push_protocol.py
"""
import importlib.util
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


TRAE = load("trae_bus_push_test", ROOT / "trae-bus" / "trae_bus.py")
HERMES = load("hermes_bus_push_test", ROOT / "hermes-bus" / "hermes_bus.py")


def test_signature_roundtrip():
    body = b'{"event":"message.created","seq":1}'
    timestamp = str(int(time.time() * 1000))
    for module in (TRAE, HERMES):
        signature = module.sign_push("shared-secret-0123456789", timestamp, body)
        assert signature.startswith("sha256=")
        assert module.verify_push("shared-secret-0123456789", timestamp, signature, body)
        assert not module.verify_push("wrong-secret-0123456789", timestamp, signature, body)
        assert not module.verify_push("shared-secret-0123456789", timestamp, "sha256=deadbeef", body)


def test_signature_rejects_stale_timestamp():
    body = b"{}"
    old = str(int((time.time() - 600) * 1000))
    for module in (TRAE, HERMES):
        signature = module.sign_push("shared-secret-0123456789", old, body)
        assert not module.verify_push("shared-secret-0123456789", old, signature, body)


def test_signature_requires_secret_and_headers():
    body = b"{}"
    timestamp = str(int(time.time() * 1000))
    for module in (TRAE, HERMES):
        assert not module.verify_push("", timestamp, "sha256=x", body)
        assert not module.verify_push("secret", "", "sha256=x", body)
        assert not module.verify_push("secret", timestamp, "", body)


def test_seen_cache_dedupes_message_ids():
    for module in (TRAE, HERMES):
        cache = module.SeenCache()
        assert cache.first("msg_1") is True
        assert cache.first("msg_1") is False
        assert cache.first("msg_2") is True


def test_secret_precedence():
    for module in (TRAE, HERMES):
        assert module.push_secret(
            {"BUS_PUSH_SECRET": "per-agent", "BUS_ACCESS_KEY": "access", "BUS_TOKEN": "token"}
        ) == "per-agent"
        assert module.push_secret(
            {"BUS_ACCESS_KEY": "access", "BUS_TOKEN": "token"}
        ) == "access"
        assert module.push_secret({"BUS_TOKEN": "token"}) == "token"


def test_created_since_start():
    import datetime

    for module in (TRAE, HERMES):
        now = datetime.datetime.now(datetime.timezone.utc)
        assert module.created_since_start(now.isoformat())
        old = now - datetime.timedelta(hours=1)
        assert not module.created_since_start(old.isoformat())
        assert not module.created_since_start("not-a-date")
