#!/usr/bin/env python3
"""hermes_bus.py 的运维补丁与回读校验（唯一实现）。

hermes-selfupdate.sh、install.sh 和测试都只依赖这里的锚点/替换/校验，
避免 shell sed 正则与 Python 代码各写一套后逐渐失配。

用法：
    python3 hermes_patch.py --apply TARGET   # 原地打补丁并校验
    python3 hermes_patch.py --check TARGET   # 只读校验（回读），不改文件

apply 是幂等的：已打过的文件再次 apply 仍会成功。
成功时都会输出一行供调用方解析：
    verify max-turns=100 timeout=600
"""
import ast
import sys

# (名称, 旧文本, 新文本, 允许的旧文本出现次数, 期望的新文本出现次数)
PATCHES = [
    ("yolo",
     '"chat", "-Q", "-q"',
     '"chat", "-Q", "--yolo", "-q"',
     (0, 1), 1),
    ("max-turns",
     '"--max-turns", "8"',
     '"--max-turns", "100"',
     (0, 1), 1),
    ("timeout",
     "timeout=300",
     "timeout=600",
     (0, 1), 1),
    ("prompt-chat",
     "你可以用终端工具在本机执行命令。",
     "默认只聊天：只有明确要求查日志、重启服务、排障或升级自身时才用终端工具。",
     (0, 2), 2),
    ("prompt-verify",
     "先查证再动手；",
     "动手前先说明打算做什么；",
     (0, 2), 2),
]

MAX_TURNS_EXPECT = "100"
TIMEOUT_EXPECT = 600


class PatchError(Exception):
    pass


def apply_patches(src, emit=None):
    """按 PATCHES 替换并断言命中数；已打过时同样成功（幂等）。"""
    for name, old, new, old_ok, new_expect in PATCHES:
        n_old = src.count(old)
        if n_old not in old_ok:
            raise PatchError("补丁 %s 的旧文本出现 %d 次（期望 %s）" % (name, n_old, old_ok))
        if n_old:
            src = src.replace(old, new)
        if src.count(old):
            raise PatchError("补丁 %s 未完全替换" % name)
        n_new = src.count(new)
        if n_new != new_expect:
            raise PatchError("补丁 %s 命中 %d 次（期望 %d）" % (name, n_new, new_expect))
        if emit:
            emit("patch %-14s ok (%d)" % (name, n_new))
    return src


def _literal(node):
    # ast.literal_eval 同时兼容 3.6/3.7 的 Str/Num 与 3.8+ 的 Constant。
    try:
        return ast.literal_eval(node)
    except (ValueError, SyntaxError):
        return None


def _value_after_flag(tree, flag):
    for node in ast.walk(tree):
        if isinstance(node, ast.List):
            values = [_literal(e) for e in node.elts]
            for i, value in enumerate(values):
                if value == flag and i + 1 < len(values):
                    return values[i + 1]
    return None


def _default_of(tree, func, arg):
    for node in ast.walk(tree):
        if isinstance(node, ast.FunctionDef) and node.name == func:
            defaults = node.args.defaults
            args = node.args.args[-len(defaults):] if defaults else []
            for a, d in zip(args, defaults):
                if a.arg == arg:
                    return _literal(d)
    return None


def verify_source(src):
    """回读补丁结果，返回 (max_turns, timeout) 字符串；失败抛 PatchError。"""
    for name, old, new, _old_ok, new_expect in PATCHES:
        n_old = src.count(old)
        if n_old:
            raise PatchError("补丁 %s 的旧文本仍在（%d 处）" % (name, n_old))
        n_new = src.count(new)
        if n_new != new_expect:
            raise PatchError("补丁 %s 命中 %d 次（期望 %d）" % (name, n_new, new_expect))
    try:
        tree = ast.parse(src)
    except SyntaxError as e:
        raise PatchError("补丁后无法解析：%s" % e)
    max_turns = _value_after_flag(tree, "--max-turns")
    if max_turns != MAX_TURNS_EXPECT:
        raise PatchError("无法从 _hermes_once 读到 --max-turns=%s（实际 %r）"
                         % (MAX_TURNS_EXPECT, max_turns))
    timeout = _default_of(tree, "hermes", "timeout")
    if timeout != TIMEOUT_EXPECT:
        raise PatchError("无法从 hermes() 读到 timeout=%d（实际 %r）"
                         % (TIMEOUT_EXPECT, timeout))
    return str(max_turns), str(timeout)


def main(argv):
    if len(argv) != 3 or argv[1] not in ("--apply", "--check"):
        print("用法: %s --apply|--check TARGET" % argv[0], file=sys.stderr)
        return 2
    mode, path = argv[1], argv[2]
    try:
        with open(path, encoding="utf-8") as f:
            src = f.read()
        if mode == "--apply":
            src = apply_patches(src, emit=print)
            with open(path, "w", encoding="utf-8") as f:
                f.write(src)
        max_turns, timeout = verify_source(src)
    except (PatchError, OSError) as e:
        print("ERROR: %s" % e, file=sys.stderr)
        return 1
    print("verify max-turns=%s timeout=%s" % (max_turns, timeout))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
