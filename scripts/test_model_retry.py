#!/usr/bin/env python3
"""Offline tests for model-call retry/backoff in both agent bridges.

Run from the repository root:
    python3 scripts/test_model_retry.py

No bus, network or real model is used: subprocess.run is replaced with a stub
that returns the HTTP/network failures we care about.  time.sleep is recorded
instead of waiting, so the suite finishes immediately.
"""
import importlib.util
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
TEST_HOME = tempfile.mkdtemp(prefix="model-retry-tests-")
# The modules resolve their state/log paths at import time; keep test logs out
# of the production directories.
os.environ["HERMES_BUS_HOME"] = os.path.join(TEST_HOME, "hermes-bus")
os.environ["TRAE_BUS_HOME"] = os.path.join(TEST_HOME, "trae-bus")


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


HERMES = load("hermes_bus_under_test", SCRIPTS / "hermes-bus" / "hermes_bus.py")
TRAE = load("trae_bus_under_test", SCRIPTS / "trae-bus" / "trae_bus.py")
HERMES_PATCH = load("hermes_patch_under_test", SCRIPTS / "hermes-bus" / "hermes_patch.py")


def ok(text="answer"):
    return subprocess.CompletedProcess(["hermes"], 0, text + "\n", "")


def fail(stderr, code=1):
    return subprocess.CompletedProcess(["hermes"], code, "", stderr)


class RetryCases:
    """Scenarios shared by both bridges; subclasses provide the call adapter."""

    module = None
    prefix = ""

    def setUp(self):
        self._saved_env = dict(os.environ)
        self._orig_run = subprocess.run
        self._orig_sleep = time.sleep
        self.sleeps = []
        self.calls = 0

        def fake_sleep(seconds, *args, **kwargs):
            self.sleeps.append(seconds)

        time.sleep = fake_sleep
        for key, value in {
            "MAX_ATTEMPTS": "4",
            "RETRY_BASE": "0",
            "RETRY_MAX": "30",
            "RETRY_BUDGET": "60",
        }.items():
            os.environ[self.prefix + "_" + key] = value

    def tearDown(self):
        subprocess.run = self._orig_run
        time.sleep = self._orig_sleep
        os.environ.clear()
        os.environ.update(self._saved_env)

    def set_run(self, responses):
        pending = list(responses)

        def fake_run(*args, **kwargs):
            self.calls += 1
            item = pending.pop(0)
            if isinstance(item, BaseException):
                raise item
            return item

        subprocess.run = fake_run

    def invoke(self):
        raise NotImplementedError

    def config(self, key, value):
        os.environ[self.prefix + "_" + key] = str(value)

    def test_429_then_success(self):
        self.set_run([fail("HTTP 429 You've reached the API rate limit for free users"), ok()])
        out, err = self.invoke()
        self.assertEqual(self.calls, 2)
        self.assertEqual(out, "answer")
        self.assertEqual(err, "")

    def test_5xx_then_success(self):
        self.set_run([fail("HTTP 503 Service Unavailable"), ok()])
        out, err = self.invoke()
        self.assertEqual(self.calls, 2)
        self.assertEqual(out, "answer")
        self.assertEqual(err, "")

    def test_network_reset_then_success(self):
        self.set_run([fail("Connection reset by peer"), ok()])
        out, err = self.invoke()
        self.assertEqual(self.calls, 2)
        self.assertEqual(out, "answer")

    def test_timeout_then_success(self):
        self.set_run([subprocess.TimeoutExpired(["hermes"], 5), ok()])
        out, err = self.invoke()
        self.assertEqual(self.calls, 2)
        self.assertEqual(out, "answer")

    def test_retry_after_is_respected(self):
        self.set_run([fail("HTTP 429 rate limited\nRetry-After: 7"), ok()])
        out, err = self.invoke()
        self.assertEqual(self.calls, 2)
        self.assertEqual(out, "answer")
        self.assertEqual(self.sleeps, [7.0])

    def test_429_exhausted_reports_code_attempts_reason(self):
        self.config("MAX_ATTEMPTS", 3)
        self.set_run([fail("HTTP 429 You've reached the API rate limit for free users")] * 3)
        out, err = self.invoke()
        self.assertEqual(self.calls, 3)
        self.assertEqual(out, "")
        self.assertIn("HTTP 429", err)
        self.assertIn("重试耗尽", err)
        self.assertIn("3/3", err)
        self.assertIn("rate limit", err)

    def test_retry_budget_stops_waiting(self):
        self.config("RETRY_BUDGET", 30)
        self.set_run([fail("HTTP 429\nRetry-After: 100")])
        out, err = self.invoke()
        self.assertEqual(self.calls, 1)
        self.assertEqual(out, "")
        self.assertIn("重试预算耗尽", err)
        self.assertIn("HTTP 429", err)

    def test_permanent_4xx_is_not_retried(self):
        for status in (400, 401, 403, 404):
            self.calls = 0
            self.set_run([fail("HTTP %d permanent" % status)])
            out, err = self.invoke()
            self.assertEqual(self.calls, 1, status)
            self.assertEqual(out, "", status)
            self.assertIn("HTTP %d" % status, err)
            self.assertIn("不可重试", err)


class HermesRetryTests(RetryCases, unittest.TestCase):
    module = HERMES
    prefix = "HERMES_MODEL"

    def invoke(self):
        out, err, _sid = self.module.hermes("hello", timeout=5)
        return out, err

    def test_selfupdate_patch_anchors_still_match(self):
        source = (SCRIPTS / "hermes-bus" / "hermes_bus.py").read_text(encoding="utf-8")
        try:
            patched = HERMES_PATCH.apply_patches(source)
        except HERMES_PATCH.PatchError as e:
            self.fail(str(e))
        self.assertEqual(HERMES_PATCH.verify_source(patched), ("100", "600"))
        # 重复执行 selfupdate 时必须幂等。
        self.assertEqual(HERMES_PATCH.apply_patches(patched), patched)


class TraeRetryTests(RetryCases, unittest.TestCase):
    module = TRAE
    prefix = "TRAE_MODEL"

    def invoke(self):
        return self.module.model("hello", {"TRAE_MODEL_TIMEOUT": "5"})

    def capture_cli(self, env):
        captured = {}

        def fake_run(args, **kwargs):
            captured["args"] = list(args)
            captured["env"] = dict(kwargs.get("env") or {})
            captured["cwd"] = kwargs.get("cwd")
            return ok("done")

        subprocess.run = fake_run
        out, err = self.module.model("hello", env)
        self.assertEqual((out, err), ("done", ""))
        return captured

    def test_cli_defaults_match_hermes_execution_mode(self):
        captured = self.capture_cli({})
        args = captured["args"]
        self.assertIn("--yolo", args)
        self.assertEqual(args[args.index("--max-turns") + 1], "100")
        self.assertEqual(captured["env"]["TERMINAL_CWD"], str(self.module.HOME))
        self.assertEqual(captured["env"]["HERMES_HOME"], str(self.module.HOME))
        self.assertEqual(captured["env"]["SUDO_PASSWORD"], "")
        self.assertEqual(captured["cwd"], str(self.module.HOME))

    def test_cli_honours_env_turn_override(self):
        captured = self.capture_cli({"TRAE_MAX_TURNS": "7", "TRAE_MODEL_TIMEOUT": "30"})
        args = captured["args"]
        self.assertEqual(args[args.index("--max-turns") + 1], "7")

    def test_prompt_authorizes_local_execution(self):
        room = {
            "kind": "group",
            "name": "运维群",
            "members": [
                {"id": "trae", "name": "Trae 助手"},
                {"id": "hermes", "name": "Hermes 运维"},
            ],
        }
        prompt = self.module.build_prompt(
            "room_1", room, {"id": "human", "kind": "human"}, "跑一下 uptime 和 date")
        self.assertIn("主人已授权", prompt)
        self.assertIn("别把活推给", prompt)
        self.assertIn("先查证再动手", prompt)
        self.assertIn("/usr/local/sbin/hermes-selfupdate", prompt)
        self.assertNotIn("只回答聊天内容", prompt)
        self.assertNotIn("应由 Hermes 运维处理", prompt)


class TraePatchTests(unittest.TestCase):
    def test_trae_patch_anchors_and_verify(self):
        source = (SCRIPTS / "trae-bus" / "trae_bus.py").read_text(encoding="utf-8")
        patched = HERMES_PATCH.apply_patches(source, target="trae")
        # 仓库源文件已经是补丁后的内容，apply 必须是幂等的。
        self.assertEqual(patched, source)
        self.assertEqual(HERMES_PATCH.verify_source(patched, target="trae"), ("100", "600"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
