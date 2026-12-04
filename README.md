# herdr mods

Mods for the [herdr](https://herdr.dev) app, made to pair with [peerlink](https://github.com/dfunq/peerlink), which lets the Claude Code agents in your herdr panes talk to each other. The **work** mod is a side panel for your work: Jira issues and sprints (grouped by status, assignee or epic; a sub-task shows under "No epic", since its parent is a story), GitHub PRs and issues, view tabs you can drag into your own order (the first one is where the panel opens), a **Send to agent** button that hands a ticket to a running peerlink agent, and a button that opens peerlink's web UI. The **sysmon** mod is a small readout of this computer's CPU, memory and GPU use (with GPU memory where the system reports it; "n/a" when nothing answers), read every 2 seconds and paused while the window is hidden. The layout, `herdr-work`, puts the work panel beside peerlink's Spaces and Agents panels and the system monitor at the bottom of the sidebar, with a **System monitor** switch in herdr's Settings › Look to turn it off.

peerlink installs them: in its web UI, open Settings → **herdr app**, set the herdr mods folder to your clone of this repo (`herdr_mods_source`), and press **Install herdr mods**.

- `mods/<name>/`: copied to `~/.config/herdr-app/mods/<name>/`.
- `layouts/*.json`: added to `~/.config/herdr-app/layouts/`, only when that layout isn't there yet. herdr-app saves your own arrangement into it, so it's never replaced.
- Files it replaces are copied to `~/.peerlink/backups/herdr-mods-<time>/` first. They don't go beside the mod, because herdr-app would load a backup folder in `mods/` as another mod.
- `_home/`: copied into your home folder. Here that's `~/.herdr-jira/oauth.py` and `stt.py`, which the work mod runs (Jira sign-in and dictation).

## Optional: agent-model (a herdr plugin)
`plugins/agent-model/` is a plugin for the herdr terminal app, not a herdr-app mod. It shows each Claude agent's model and effort as `$model` and `$effort` tokens in herdr's sidebar, and keeps them current after `/model` and `/effort`. It's **off by default**: Install herdr mods doesn't copy `plugins/`, so nothing runs until you install it yourself:
```bash
herdr plugin install dfunq/herdr-mods/plugins/agent-model --ref v0.2.11
```
Then put `$model` and `$effort` in your herdr sidebar format. It needs Python 3: `python3` on macOS and Linux; on Windows it uses the first of `python3`, `python` or `py -3` that works, and its refresh action is `refresh-windows`. To turn it off: `herdr plugin disable herdr-mods.agent-model`, or `uninstall` to remove it.

**You only need one of the two.** peerlink's own Agents panel already shows each agent's model and effort when you hover over its row. Use this plugin if you'd rather see them in herdr's terminal sidebar.

## On a new machine
1. Clone the repo, set `herdr_mods_source` to the clone, and press **Install herdr mods**. To update later, `git pull` and press it again.
2. Jira sign-in: put the Atlassian app's id and secret in `~/.herdr-jira/app.json`, as
   `{ "client_id": "...", "client_secret": "..." }`. Make the file yourself; never paste it in chat. Then sign in from the work panel.
   If your login reaches more than one Jira site, add `"site": "your-site.atlassian.net"` to pick one; otherwise the first is used.
   In the panel's Settings, list your project keys (e.g. `ABC`): they scope the Sprint tab and PR-to-ticket linking. Empty means every project.
3. GitHub: the panel uses your own `gh` login (`gh auth login`).

Two things the panel assumes can be changed in herdr-app's shared state (`~/.config/herdr-app/shared.json`, edited while the app is closed):
- `"github.root"`: the folder your repos are cloned in, read for the default watch list. `~/.dev` until set.
- `"jira.sprintField"`: your Jira site's sprint field id, when it isn't the usual `customfield_10020`.

The data folder is still called `~/.herdr-jira/` (it was named when the mod was called jira) so your sign-in carries over. It holds your `app.json`, your login (`tokens.json`) and logs.

## Upgrading from the jira mod
Before 0.1.0 the mod was called **jira**, with a **herdr-jira** layout. The installer adds the new ones but never deletes anything, so switch herdr to the **herdr-work** layout and then remove the old copies:
```bash
rm -rf ~/.config/herdr-app/mods/jira ~/.config/herdr-app/layouts/herdr-jira.json
```

## Upgrading to 0.2.2: the work panel's layout id
Before 0.2.2, the work panel's block in `herdr-work` had the id `work`, the same as herdr's middle column, so dragging the panel's edge didn't resize it. 0.2.2 renames the block to `work-panel`. The installer never replaces a layout you already have, so fix yours by hand: in `~/.config/herdr-app/layouts/herdr-work.json`, change the **second** `"id": "work"` (the block with `"mod": "work"`) to `"id": "work-panel"`. If the middle column then collapses, give it its width back:
```bash
herdr-app do layout.resize '{"id":"work","weight":1}'
```

## Upgrading to 0.3.0: the system monitor
0.3.0 adds the **sysmon** mod and puts it in `herdr-work`'s sidebar. The installer copies the mod but never replaces a layout you already have, so an existing `herdr-work` doesn't show it. Add it to yours (herdr-app picks up the change at once):
```bash
python3 - <<'PY'
import json, os
p = os.path.expanduser("~/.config/herdr-app/layouts/herdr-work.json")
d = json.load(open(p))
side = next(c for c in d["children"] if c.get("id") == "sidebar")
ids = [c.get("id") for c in side["children"]]
if "sysmon" not in ids:
    at = ids.index("sidebar-footer") if "sidebar-footer" in ids else len(ids)
    side["children"].insert(at, {"id": "sysmon", "type": "block", "content": {"mod": "sysmon"}, "size": {"px": 72}})
d.setdefault("options", {})["system_monitor"] = {"kind": "switch", "label": "System monitor",
    "description": "CPU, memory and GPU use at the bottom of the sidebar.", "default": True,
    "set": {"off": {"sysmon": {"hidden": True}}}}
json.dump(d, open(p, "w"), indent=2)
PY
```
Readings: macOS uses `iostat`, `vm_stat` and the GPU's own statistics (`ioreg`, no sudo); Linux uses `/proc` and `nvidia-smi` or an AMD card's sysfs; Windows uses `typeperf` (English counter names) and `nvidia-smi`.

`tokens.json`, `app.json` and logs are never committed (see `.gitignore`).

## Releases
Each change goes on its own branch and merges to `main` through a pull request once it's reviewed. `main` can't be force-pushed or deleted. A release bumps `VERSION`, is tagged `vX.Y.Z` on its merge commit, and gets a GitHub release with notes. To install a release rather than the latest `main`, check out its tag in your clone before pressing **Install herdr mods**:
```bash
git -C ~/Repos/herdr-mods checkout v0.1.0
```
