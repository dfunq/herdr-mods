#!/usr/bin/env python3
"""The [voice] guard for Claude Code: a UserPromptSubmit hook. A prompt that starts with "[voice]" was typed by the
microphone, so Claude is told, with that prompt, that it is a request and never your approval (voicehost.VOICE_RULE).
Any other prompt passes untouched. Standard library only.

    voice_hook.py                 the hook itself: reads Claude Code's JSON on stdin
    voice_hook.py install         add it to ~/.claude/settings.json (backed up first; once only)
    voice_hook.py remove          take it out again
    voice_hook.py status          whether it's there

CLAUDE_CONFIG_DIR moves Claude Code's folder, as it does for Claude Code itself.
"""
import json
import os
import shutil
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from voicehost import CONFIG, VOICE_RULE  # noqa: E402

PREFIX = "[voice]"
MARK = "voice_hook.py"  # how our entry is found in settings.json


def context_for(prompt):
    """What Claude is told with this prompt, or None."""
    return VOICE_RULE if str(prompt or "").lstrip().startswith(PREFIX) else None


def switched_off(path=None):
    """Whether the owner switched the guard off in the Voice tab. Claude Code reads its hooks only when a session
    starts, so a session that was already running keeps calling this after the switch removed it from settings.json:
    the switch is read here, each time, so off means off at once. Only a real false counts; a missing or unreadable
    config keeps the guard on."""
    try:
        with open(path or CONFIG, encoding="utf-8") as f:
            return json.load(f).get("voice_guard") is False
    except (OSError, ValueError, AttributeError):
        return False


def hook(stdin, stdout):
    try:
        data = json.load(stdin)
    except ValueError:
        return 0
    if switched_off():
        return 0
    extra = context_for(data.get("prompt") if isinstance(data, dict) else "")
    if extra:
        json.dump({"hookSpecificOutput": {"hookEventName": "UserPromptSubmit", "additionalContext": extra}}, stdout)
    return 0


def settings_path():
    base = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".claude")
    return os.path.join(base, "settings.json")


def command(python=None, script=None):
    python = python or sys.executable or ("python" if os.name == "nt" else "python3")
    script = script or os.path.abspath(__file__)
    return f'"{python}" "{script}"'


def _entries(settings):
    hooks = settings.get("hooks") if isinstance(settings.get("hooks"), dict) else {}
    groups = hooks.get("UserPromptSubmit") if isinstance(hooks.get("UserPromptSubmit"), list) else []
    return hooks, groups


def is_ours(group):
    return isinstance(group, dict) and any(isinstance(h, dict) and MARK in str(h.get("command") or "")
                                           for h in group.get("hooks") or [])


def installed(settings):
    return any(is_ours(g) for g in _entries(settings)[1])


def read_settings(path):
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except FileNotFoundError:
        return {}
    return data if isinstance(data, dict) else None


def write_settings(path, data):
    if os.path.exists(path):
        shutil.copy2(path, f"{path}.herdr-voice-{time.strftime('%Y%m%d-%H%M%S')}.bak")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.herdr-voice-{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
        f.write("\n")
    os.replace(tmp, path)


def install(path=None):
    """Adds the hook once. {"ok", "changed", "path"} or {"ok": False, "error"}."""
    path = path or settings_path()
    try:
        data = read_settings(path)
    except ValueError as err:
        return {"ok": False, "error": f"{path} isn't valid JSON, so it was left alone: {err}"}
    if data is None:
        return {"ok": False, "error": f"{path} isn't a JSON object, so it was left alone"}
    if installed(data):
        return {"ok": True, "changed": False, "path": path}
    hooks, groups = _entries(data)
    groups.append({"hooks": [{"type": "command", "command": command()}]})
    hooks["UserPromptSubmit"] = groups
    data["hooks"] = hooks
    write_settings(path, data)
    return {"ok": True, "changed": True, "path": path}


def remove(path=None):
    path = path or settings_path()
    try:
        data = read_settings(path)
    except ValueError as err:
        return {"ok": False, "error": f"{path} isn't valid JSON, so it was left alone: {err}"}
    if not data or not installed(data):
        return {"ok": True, "changed": False, "path": path}
    hooks, groups = _entries(data)
    hooks["UserPromptSubmit"] = [g for g in groups if not is_ours(g)]
    if not hooks["UserPromptSubmit"]:
        del hooks["UserPromptSubmit"]
    write_settings(path, data)
    return {"ok": True, "changed": True, "path": path}


def status(path=None):
    path = path or settings_path()
    try:
        data = read_settings(path) or {}
    except ValueError:
        data = {}
    return {"ok": True, "installed": installed(data), "path": path}


def main(argv=None):
    args = list(sys.argv[1:] if argv is None else argv)
    if not args:
        return hook(sys.stdin, sys.stdout)
    what = {"install": install, "remove": remove, "status": status}.get(args[0])
    if not what:
        sys.exit(__doc__)
    out = what()
    print(json.dumps(out))
    return 0 if out.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
