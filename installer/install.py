#!/usr/bin/env python3
"""Install herdr mods from this clone into the herdr app, with no other program needed (Python 3.9+, standard library).

    python3 installer/install.py            install what's in the clone
    python3 installer/install.py --pull     first bring the clone up to date when that's safe (Upgrade & re-install)
    python3 installer/install.py --json     print the result as JSON (the Settings window reads it)
    python3 installer/install.py --check    only say whether the clone's remote has a newer version (installs nothing)

What it does, and never more:
- mods/<name>/ is copied into the herdr app's mods folder (HERDR_APP_HOME, else ~/.config/herdr-app/mods).
- layouts/*.json is added only when you don't have that layout yet: herdr-app saves your arrangement into it. A layout
  you have gets the steps in layouts/upgrades.json that haven't run here yet (herdr_layouts.py).
- _home/.herdr-*/ is copied into your home folder, and nothing else there.
- What it replaces is copied first to ~/.herdr-mods/backups/herdr-mods-<time>/ (not beside the mods: herdr-app runs every
  folder in mods/). It never deletes: a renamed mod or layout leaves the old one behind.
- A mod's keys.json (the keys it suggests) is merged into herdr-app's keys.json: a key is added only when that key is
  free (however its modifiers are written) and its action has no key in any section yet, never replacing one you use,
  and never again once added (remove it to keep it off). The file keeps its indent.
- It writes what it installed to mods/peerlink-version.json (the Spaces list and the Settings window read it).
plugins/, logs, jsconfig.json and editor types are never copied.
"""
import argparse
import json
import os
import shutil
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import herdr_layouts  # noqa: E402
import herdr_pull  # noqa: E402

SKIP = {"tokens.json", "app.json", "jsconfig.json", ".DS_Store", ".git", "__pycache__", "node_modules"}
# Which layout upgrade steps already ran here. peerlink's installer kept the same record in its own folder: it's read
# once when this one has none, so a step peerlink already applied isn't applied again.
RECORD = "layout-upgrades.json"
# Mod keys this installer added once, as "section/key": one you remove afterwards isn't added back.
KEYS_RECORD = "keys-added.json"
PEERLINK_RECORD = os.path.join(".peerlink", "herdr-layout-upgrades.json")


def home():
    return os.path.expanduser("~")


def app_home():
    return os.environ.get("HERDR_APP_HOME") or os.path.join(home(), ".config", "herdr-app")


def state_home():
    """Our own folder for backups and records: ~/.herdr-mods (a .herdr-* folder, like the ones _home ships)."""
    return os.path.join(home(), ".herdr-mods")


def tilde(p):
    h = home()
    return "~" + p[len(h):] if p == h or p.startswith(h + os.sep) else p


def files_under(root):
    """(relative path, absolute path) of each file under root that is installed. Symlinks aren't followed."""
    out = []
    for dirpath, dirs, files in os.walk(root):
        dirs[:] = sorted(x for x in dirs if x not in SKIP and not os.path.islink(os.path.join(dirpath, x)))
        for f in sorted(files):
            full = os.path.join(dirpath, f)
            if f in SKIP or f.endswith((".log", ".d.ts", ".pyc")) or os.path.islink(full):
                continue
            out.append((os.path.relpath(full, root), full))
    return out


def record_path():
    """Where the layout upgrade record lives, carrying over peerlink's record the first time."""
    path = os.path.join(state_home(), RECORD)
    old = os.path.join(home(), PEERLINK_RECORD)
    if not os.path.exists(path) and os.path.isfile(old):
        try:
            os.makedirs(state_home(), exist_ok=True)
            shutil.copy2(old, path)
        except OSError:
            pass
    return path


# Modifier spellings that mean the same key, so shift-ctrl-s and ctrl-shift-s are one chord.
MODIFIER_NAMES = {"control": "ctrl", "command": "cmd", "super": "cmd", "option": "alt", "opt": "alt"}


def chord(key):
    """A key with its modifiers in one order and spelling: "Shift-Ctrl-S" and "ctrl-shift-s" give the same chord.
    The last part is the key itself, so "cmd--" is cmd and minus."""
    k = key.strip().lower()
    if k.endswith("--"):
        mods, base = k[:-2], "-"
    elif "-" in k[:-1]:
        mods, base = k.rsplit("-", 1)
    else:
        return k
    names = sorted({MODIFIER_NAMES.get(m, m) for m in mods.split("-") if m})
    return "-".join(names + [base])


def json_indent(raw):
    """The indent a JSON file is written with (spaces or a tab), or None for one written on a single line."""
    for line in raw.splitlines()[1:]:
        stripped = line.lstrip(" \t")
        if stripped and stripped != line:
            lead = line[:len(line) - len(stripped)]
            return "\t" if lead.startswith("\t") else len(lead)
    return None


def merge_keys(src, app, back_up):
    """Adds each mod's suggested keys (mods/<name>/keys.json) to herdr-app's keys.json where the key is free and the
    action has no key yet. Returns (added ["section key -> action"], notes)."""
    mods, path = os.path.join(src, "mods"), os.path.join(app, "keys.json")
    wanted = []
    for name in sorted(os.listdir(mods)) if os.path.isdir(mods) else []:
        f = os.path.join(mods, name, "keys.json")
        if not os.path.isfile(f):
            continue
        try:
            with open(f) as fh:
                data = json.load(fh)
        except (OSError, ValueError) as e:
            return [], [f"mods/{name}/keys.json isn't readable JSON: {e}"]
        for section, keys in data.items() if isinstance(data, dict) else []:
            for key, action in keys.items() if isinstance(keys, dict) else []:
                if isinstance(action, str):
                    wanted.append((section, key, action))
    if not wanted:
        return [], []
    if not os.path.isfile(path):
        return [], ["herdr-app has no keys.json yet (start herdr once): the mods' keys weren't added"]
    try:
        with open(path) as fh:
            raw = fh.read()
        mine = json.loads(raw)
        if not isinstance(mine, dict):
            raise ValueError("not an object")
    except (OSError, ValueError) as e:
        return [], [f"couldn't read your keys.json, so the mods' keys weren't added: {e}"]
    rec_path = os.path.join(state_home(), KEYS_RECORD)
    try:
        with open(rec_path) as fh:
            done = set(json.load(fh))
    except (OSError, ValueError, TypeError):
        done = set()
    # An action bound anywhere (any section) already has a key; a chord is taken in its section however it's spelled.
    bound = {a for sec in mine.values() if isinstance(sec, dict) for a in sec.values()}
    added = []
    for section, key, action in wanted:
        tag = f"{section}/{key}"
        sec = mine.get(section)
        if tag in done or (sec is not None and not isinstance(sec, dict)):
            continue
        sec = mine.setdefault(section, {})
        if action in bound or chord(key) in {chord(k) for k in sec}:
            continue
        sec[key] = action
        bound.add(action)
        done.add(tag)
        added.append(f"{section} {key} -> {action}")
    if not added:
        return [], []
    back_up(path)
    tmp = f"{path}.herdr-mods-{os.getpid()}"
    with open(tmp, "w") as fh:
        # Written back with the file's own indent and final newline (a backup of the original is kept).
        json.dump(mine, fh, indent=json_indent(raw), ensure_ascii=False)
        if raw.endswith("\n"):
            fh.write("\n")
    os.replace(tmp, path)
    try:
        os.makedirs(state_home(), exist_ok=True)
        with open(rec_path, "w") as fh:
            json.dump(sorted(done), fh, indent=2)
    except OSError as e:
        return added, [f"couldn't write {tilde(rec_path)}: {e}"]
    return added, []


def plan_install(src, app):
    """What would be copied: (plan [(destination, source file)], mod names, layouts kept, home files skipped)."""
    plan, h = [], home()
    mods = os.path.join(src, "mods")
    names = sorted(n for n in os.listdir(mods) if os.path.isdir(os.path.join(mods, n))) if os.path.isdir(mods) else []
    for name in names:
        for rel, full in files_under(os.path.join(mods, name)):
            plan.append((os.path.join(app, "mods", name, rel), full))
    layouts, layouts_kept = os.path.join(src, "layouts"), []
    for f in sorted(os.listdir(layouts)) if os.path.isdir(layouts) else []:
        if f.endswith(".json") and f != "upgrades.json" and os.path.isfile(os.path.join(layouts, f)):
            if os.path.exists(os.path.join(app, "layouts", f)):
                layouts_kept.append(f)
            else:
                plan.append((os.path.join(app, "layouts", f), os.path.join(layouts, f)))
    home_skipped = []
    home_src = os.path.join(src, "_home")
    for rel, full in files_under(home_src) if os.path.isdir(home_src) else []:
        top = rel.split(os.sep, 1)
        dest = os.path.join(h, rel)
        # Where it really lands: a ~/.herdr-x that is a symlink, or one inside it, must not carry the write elsewhere.
        base = os.path.join(os.path.realpath(h), top[0])
        inside = os.path.realpath(base) == base and os.path.commonpath([os.path.realpath(dest), base]) == base
        if len(top) == 2 and top[0].startswith(".herdr-") and top[0] != ".herdr-" and inside:
            plan.append((dest, full))
        else:
            home_skipped.append(rel)
    return plan, names, layouts_kept, home_skipped


def install(src, pull=False, pull_anyway=False):
    """Installs from src. Returns (exit code, result dict)."""
    src = os.path.abspath(os.path.expanduser(src))
    if not os.path.isdir(src):
        return 2, {"ok": False, "error": f"{src} isn't a folder"}
    app, h = app_home(), home()
    if not os.path.isdir(os.path.join(app, "mods")):
        return 3, {"ok": False, "error": f"the herdr app isn't set up here ({tilde(app)} has no mods folder): start herdr once, then install"}
    update = herdr_pull.update(src, anyway=pull_anyway) if pull else None
    plan, names, layouts_kept, home_skipped = plan_install(src, app)
    if not plan and not layouts_kept:
        return 2, {"ok": False, "error": f"nothing to install in {tilde(src)}: it needs mods/<name>/, layouts/ or _home/", "pull": update}
    backup = os.path.join(state_home(), "backups", time.strftime("herdr-mods-%Y%m%d-%H%M%S"))
    before = herdr_layouts.read_stamp(app)
    copied, kept = [], []

    def back_up(dest):
        rel = os.path.join("herdr-app", os.path.relpath(dest, app)) if dest.startswith(app + os.sep) \
            else os.path.join("home", os.path.relpath(dest, h))
        os.makedirs(os.path.dirname(os.path.join(backup, rel)), exist_ok=True)
        shutil.copy2(dest, os.path.join(backup, rel))
        kept.append(rel)

    for dest, full in plan:
        with open(full, "rb") as f:
            data = f.read()
        try:
            with open(dest, "rb") as f:
                if f.read() == data:
                    continue
            back_up(dest)
        except FileNotFoundError:
            pass
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        tmp = f"{dest}.herdr-mods-{os.getpid()}"
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, dest)
        copied.append(tilde(dest))
    upgrades = herdr_layouts.upgrade_layouts(src, os.path.join(app, "layouts"), record_path(), back_up)
    keys_added, keys_notes = merge_keys(src, app, back_up)
    upgrades["notes"].extend(keys_notes)
    version, clone = herdr_layouts.source_version(src), herdr_layouts.clone_state(src)
    stamp = {"version": version, "commit": herdr_layouts.head_commit(src), "source": tilde(src)}
    if version and (copied or upgrades["ran"] or not herdr_layouts.same(before, stamp)
                    or (before or {}).get("source") != stamp["source"]):
        stamp["installed_at"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
        try:
            herdr_layouts.write_stamp(app, stamp)
        except OSError as e:
            upgrades["notes"].append(f"couldn't write {herdr_layouts.STAMP}: {e}")
    return 0, {"ok": True, "mods": names, "copied": copied, "unchanged": len(plan) - len(copied),
               "backup": tilde(backup) if kept else "", "layouts_kept": layouts_kept, "home_skipped": home_skipped,
               "layout_upgrades": upgrades["ran"], "layout_notes": upgrades["notes"], "keys_added": keys_added, "version": version,
               "clone": clone, "behind": bool(clone and clone["head"] != clone["origin"]), "pull": update,
               "before": before, "installed": herdr_layouts.read_stamp(app), "loaded": herdr_layouts.read_loaded(app)}


def check(src):
    """Whether a newer version is out, installing nothing. Returns (exit code, result dict)."""
    src = os.path.abspath(os.path.expanduser(src))
    if not os.path.isdir(src):
        return 2, {"ok": False, "error": f"{src} isn't a folder"}
    r = herdr_pull.check(src)
    r["installed"] = herdr_layouts.read_stamp(app_home())
    r["ok"] = not r["why"]
    return 0, r


def check_summary(r):
    if not r.get("ok"):
        return f"Couldn't check for updates: {r.get('why') or r.get('error')}."
    if r["behind"]:
        return f"A newer version is out: {r['latest'] or 'new commits'} ({r['behind']} commit{'s' if r['behind'] != 1 else ''}; you have {r['current']}). Run with --pull to upgrade."
    return f"Up to date: {r['current']} is the newest on {r['upstream']}."


def summary(code, r):
    """The result in a few plain lines, for a terminal."""
    if not r.get("ok"):
        return f"Not installed: {r.get('error')}"
    lines = []
    p = r.get("pull") or {}
    if p.get("pulled"):
        lines.append(f"Updated the clone: {p.get('from_version') or p.get('from')} -> {p.get('to_version') or p.get('to')} ({p.get('commits')} commits).")
    elif p.get("why"):
        lines.append(f"Didn't update the clone: {p['why']}.")
    n = len(r["copied"])
    lines.append(f"Installed herdr mods {r.get('version') or '(no VERSION)'}: {n} file{'s' if n != 1 else ''} copied, {r['unchanged']} already current.")
    for u in r["layout_upgrades"]:
        lines.append(f"Layout upgrade: {u}")
    for k in r.get("keys_added") or []:
        lines.append(f"Key added: {k}")
    for note in r["layout_notes"]:
        lines.append(f"Note: {note}")
    if r["backup"]:
        lines.append(f"What it replaced is in {r['backup']}.")
    if r.get("behind") and not p.get("pulled"):
        lines.append("The clone is behind its remote: run with --pull, or pull it yourself, to get the newest version.")
    loaded = r.get("loaded") or {}
    if loaded and not herdr_layouts.same(loaded, r.get("installed")):
        lines.append(f"herdr is running {loaded.get('version')}: restart herdr to load {r.get('version')}.")
    return "\n".join(lines)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Install herdr mods from this clone into the herdr app.")
    ap.add_argument("--source", default=os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                    help="the herdr-mods clone to install from (default: the one this script is in)")
    ap.add_argument("--pull", action="store_true", help="first bring the clone up to date when that's safe")
    ap.add_argument("--pull-anyway", action="store_true", help="also pull a clean clone on another branch that is simply behind")
    ap.add_argument("--json", action="store_true", help="print the result as JSON")
    ap.add_argument("--check", action="store_true", help="only say whether a newer version is out; installs nothing")
    a = ap.parse_args(argv)
    if a.check:
        code, r = check(a.source)
        print(json.dumps(r) if a.json else check_summary(r))
        return code
    code, r = install(a.source, pull=a.pull or a.pull_anyway, pull_anyway=a.pull_anyway)
    print(json.dumps(r) if a.json else summary(code, r))
    return code


if __name__ == "__main__":
    sys.exit(main())
