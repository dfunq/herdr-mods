# herdr mods

Mods for the [herdr](https://herdr.dev) app, made to pair with [peerlink](https://github.com/dfunq/peerlink), which lets the Claude Code agents in your herdr panes talk to each other. The **work** mod is a side panel for your work: Jira issues and sprints (grouped by status, assignee or epic; a sub-task shows under "No epic", since its parent is a story), a **Board** view beside the list (one column per status; drag a card to another column to move the issue there), a search box that takes a key, plain text or JQL, with JQL suggestions as you type (fields, then operators that fit, then values from the issues loaded; arrows move, Tab or Enter takes one, Esc closes), a **?** list of common queries, and Jira's own error shown under the box when it rejects a query, GitHub PRs and issues (a PR's details have a **Merge** section: it lists what blocks the merge, offers the methods the repo allows, deleting the branch and auto-merge, and asks once before running `gh pr merge`), a GitHub **Releases** view (one row per watched repo comparing a head branch with its base, dev into main unless you set another pair (head and base fields) for that repo in Work settings › GitHub: how many commits wait to be released, with a **Release pending** badge, the open PR between them if there is one, and, when you open the row, the newest pending commits with their ticket keys and a link to GitHub's compare page; a switch beside each repo's branch pair in Work settings › GitHub turns its release watch off, which leaves it out of Releases but keeps it watched), view tabs you can drag into your own order (the first one is where the panel opens), a **Send to agent** button that hands a ticket to any running agent herdr shows (Claude Code, codex and the like, named by their pane or tab, or by peerlink when it's installed), and, when peerlink is installed, a button that opens peerlink's web UI. The **sysmon** mod is a small readout of this computer's CPU, memory and GPU use (with GPU memory where the system reports it; "n/a" when nothing answers), read every 2 seconds and paused while the window is hidden. A **System | Usage** switch on top swaps in your Claude account's usage against its plan limits: the 5-hour and 7-day percent used and when each resets, the same numbers as Claude Code's `/usage` and status line, read every 5 minutes while shown, with the signed-in account below them. It uses the login Claude Code already keeps (the macOS keychain, else `~/.claude/.credentials.json`) for that one request and never stores it; with no valid login it shows Claude Code's own cached reading, if that is for the same account, and how old it is. A chevron folds the monitor down to the switch alone. Both choices are remembered. The **view-switch** mod is a **Terminal | Board** switch at the left of herdr's header bar, before the tabs: it flips the main area between your terminals and the full-size Jira board, and turns off the tab bar's own Changes button, since the git panel opens from the work toolbar, and picking a tab, space or agent brings the terminals back (also in the command palette: Show terminals, Show Jira board). The **git** mod opens from a **Git** button in the work panel's toolbar, beside Jira and GitHub (its count is the number of changed files; turn it off in herdr's Settings › Look like Jira and GitHub), in its own panel just left of the toolbar, as wide as the Jira and GitHub panel (a drag of either is kept for both): a commit graph of the repository the focused pane is in, or of one you pick from the searchable repo menu at its top (your watched GitHub repos from the work panel, one row for each folder they are cloned in on this computer, plus *Follow the focused terminal*) (branch lanes, merge curves, a ring at HEAD, and an *Uncommitted changes* row hanging from it by a dashed line; 1,000 commits at a time, with Load more), a search box that filters the graph (by message, author, branch or tag name, or the start of a commit id) and Refs (by name), a **Graph | Refs** switch (Refs lists branches with their ahead/behind counts, remote branches, tags and stashes), and below a line you can drag, what's selected: the uncommitted files, split into Staged and Changes, with + to stage, − to unstage, ↺ to discard and a commit box (⌘↵ commits; with nothing staged the button is **Commit all**), or a commit's message, author and changed files. Click any file to see its diff. Fetch, Pull and Push sit in its header with the ahead/behind counts, and are in the command palette too (Git: Fetch, Pull, Push, Refresh, Show Graph, Show Refs). Double-click a commit with a branch on it, or a branch in Refs, to switch to it; **Check out** on a remote branch makes a local one that tracks it. It is careful with your work: just before any write it checks that HEAD and the branch are what it showed (an agent in another pane may have moved them) and that no merge or rebase is under way, and refuses with a message if not; file names are passed as literal pathspecs; Pull is fast-forward only; Push is never forced (with no upstream it pushes to `origin` and sets one); and Discard, or **Discard all…** (which asks first), saves the changes as a stash you can apply again from Refs › Stashes. It reads only while it is on screen and the window is visible. Commit drafts are kept per repository. It adapts code from the git-panel package of Herdr Power Tools by Stefano Ginella (Apache-2.0): see `mods/git/NOTICE`. The layout, `herdr-work`, puts the switch in the header, which spans the window's full width, and below it the git panel beside the work toolbar, the work panel beside peerlink's Spaces and Agents panels and the system monitor at the bottom of the sidebar. In herdr's Settings › Look, **Tools open in** picks where the toolbar's buttons open their tool: the **Side panel** (the default; one panel, the same in every space and tab) or a **Pane in the tab**, split off to the right of the current tab’s last terminal at the width the last tool pane had, or a **Pane that follows you**: the same, but when you switch to another tab, space or agent its panes close where you were and open there. A second click on the button closes that pane, and a pane you move stays where you put it. In herdr's Settings › Look, **System Monitor and Usage** turns it off and its position setting pins it above the spaces (Top) or at the bottom.

Install them from a clone of this repo, with Python 3.9 or newer and nothing else:

```bash
git clone https://github.com/dfunq/herdr-mods.git && cd herdr-mods && ./install.sh
```

On Windows, run `install.cmd` instead. Start herdr once before installing, so it has its folder. After that, the work toolbar's settings (the gear) has a **herdr mods** tab with the versions running and installed, **Check for updates** (fetches your clone's remote and says whether a newer version is out, installing nothing; `./install.sh --check` from a terminal) and **Upgrade & re-install herdr mods**: it brings your clone up to date when that's safe (a clean checkout of its main branch), then installs it again. The installer copies every mod, adds a layout only when you don't have it yet (herdr saves your arrangement into it) and otherwise applies the layout upgrades you haven't had, backs up what it replaces to `~/.herdr-mods/backups/`, and never deletes anything. `./install.sh --pull` does the same from a terminal. peerlink's **Install herdr mods** button (its web UI, Settings → herdr app) still works too.

- `mods/<name>/`: copied to `~/.config/herdr-app/mods/<name>/`.
- `layouts/*.json`: added to `~/.config/herdr-app/layouts/`, only when that layout isn't there yet. herdr-app saves your own arrangement into it, so it's never replaced.
- Files it replaces are copied to `~/.peerlink/backups/herdr-mods-<time>/` first. They don't go beside the mod, because herdr-app would load a backup folder in `mods/` as another mod.
- `_home/`: copied into your home folder. Here that's `~/.herdr-jira/stt.py`, which the work mod runs for dictation.

## Optional: agent-model (a herdr plugin)
`plugins/agent-model/` is a plugin for the herdr terminal app, not a herdr-app mod. It shows each Claude agent's model and effort as `$model` and `$effort` tokens in herdr's sidebar, and keeps them current after `/model` and `/effort`. It's **off by default**: Install herdr mods doesn't copy `plugins/`, so nothing runs until you install it yourself:
```bash
herdr plugin install dfunq/herdr-mods/plugins/agent-model --ref v0.3.1
```
Then put `$model` and `$effort` in your herdr sidebar format. It needs Python 3: `python3` on macOS and Linux; on Windows it uses the first of `python3`, `python` or `py -3` that works, and its refresh action is `refresh-windows`. To turn it off: `herdr plugin disable herdr-mods.agent-model`, or `uninstall` to remove it.

**You only need one of the two.** peerlink's own Agents panel already shows each agent's model and effort when you hover over its row. Use this plugin if you'd rather see them in herdr's terminal sidebar.

## On a new machine
1. Clone the repo, set `herdr_mods_source` to the clone, and press **Install herdr mods**. To update later, `git pull` and press it again.
2. Jira: the panel uses your own login to Atlassian's [Teamwork Graph CLI](https://github.com/atlassian/twg-cli), `twg`, the way the GitHub tab uses `gh`. Install it ([guide](https://developer.atlassian.com/cloud/twg-cli/getting-started/installation/)); its installer signs you in and asks which Jira site to use. Later, `twg login` signs in again and `twg setup default-site` switches the site. Until twg is installed and signed in, the Jira tab says what to run.
   In the panel's **Work settings** (the ⚙ in its toolbar), list your project keys (e.g. `ABC`): they scope the Sprint tab and PR-to-ticket linking. Empty means every project.
3. GitHub: the panel uses your own `gh` login (`gh auth login`).

Two things the panel assumes can be changed in herdr-app's shared state (`~/.config/herdr-app/shared.json`, edited while the app is closed):
- `"github.root"`: the folder your repos are cloned in, read for the default watch list. `~/.dev` until set.
- `"jira.sprintField"`: your Jira site's sprint field id, when it isn't the usual `customfield_10020`.

The mod's data folder is still called `~/.herdr-jira/` (it was named when the mod was called jira). It holds `stt.py` and logs.

The panel only runs twg commands that Atlassian's [command catalog](https://developer.atlassian.com/cloud/twg-cli/commands/commands-catalog/) lists as free, never ones that use Rovo Credits: `jira workitem query`, `get`, `transitions query`, `transition` and `comment create`. Status changes and comments are made as your twg user.

## Upgrading to 0.4.0: Jira through twg
Before 0.4.0 the Jira tab signed in through an Atlassian OAuth app of your own (`~/.herdr-jira/app.json`, `oauth.py` and the saved login in `tokens.json`). 0.4.0 drops that: the panel now uses your twg login, and there's no fallback. To switch:
1. Install twg and sign in, as in [On a new machine](#on-a-new-machine), step 2. Check it with `twg doctor`.
2. Press **Install herdr mods**, then quit and reopen herdr-app.
3. The installer never deletes, so the old sign-in files stay behind. Delete them once Jira loads:
   ```bash
   rm -f ~/.herdr-jira/oauth.py ~/.herdr-jira/app.json ~/.herdr-jira/tokens.json ~/.herdr-jira/tokens.lock ~/.herdr-jira/login.pid ~/.herdr-jira/login.log
   ```
   On Windows, delete the same files from `%USERPROFILE%\.herdr-jira\`. You can also delete the OAuth app in Atlassian's developer console.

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

## Upgrading to 0.7.0: the Terminal | Board switch
0.7.0 adds the **view-switch** mod and puts it at the right of `herdr-work`'s header bar. The main area becomes a stack (id `view`) holding the terminals (`main`) and the Jira board (`board`, the work mod with `{"board": true}`). The installer copies the mod but never replaces a layout you already have, so add both to yours (herdr-app picks up the change at once):
```bash
python3 - <<'PY'
import json, os
p = os.path.expanduser("~/.config/herdr-app/layouts/herdr-work.json")
d = json.load(open(p))
def find(n, i):
    if n.get("id") == i: return n
    for c in n.get("children", []):
        f = find(c, i)
        if f: return f
work = find(d, "work")
if not find(d, "view"):
    kids = work["children"]
    at = next(i for i, c in enumerate(kids) if c.get("id") == "tabs")
    tabs = kids[at]
    tabs.pop("window_drag", None)
    kids[at] = {"id": "header", "type": "row", "size": tabs.pop("size", {"px": 42}), "window_drag": True, "resizable": False,
                "children": [tabs, {"id": "view-switch", "type": "block", "content": {"mod": "view-switch"}, "size": {"px": 180}}]}
    body = find(d, "work-body")
    i = next(i for i, c in enumerate(body["children"]) if c.get("id") == "main")
    main = body["children"][i]
    body["children"][i] = {"id": "view", "type": "stack", "active": "main", "children": [main,
        {"id": "board", "type": "block", "content": {"mod": "work", "props": {"board": True}},
         "background": "background", "radius": 10, "border": {"width": 1, "color": "border"}}]}
json.dump(d, open(p, "w"), indent=2)
open(p, "a").write("\n")
PY
```
With the switch in the layout, the side panel's ⤢ button shows the board there instead of opening a tab. A board tab opened before stays until you close it. The board polls Jira only while it is the one shown.

## Upgrading to 0.8.1: System Monitor and Usage, top or bottom
0.8.1 renames the sidebar monitor's switch to **System Monitor and Usage** and adds a **Top | Bottom** position (Top pins it above the spaces), both in Settings › Look. An existing `herdr-work` layout needs the second slot and the new options. Install herdr mods adds them (see [Upgrading layouts](#upgrading-layouts)); with an older peerlink, back the layout up, then from a checkout:
```bash
python3 layouts/add-sysmon-top.py ~/.config/herdr-app/layouts/herdr-work.json
```

## Upgrading to 0.9.0: the git panel
0.9.0 adds the **git** mod. It opens from a **Git** button in the work panel's toolbar, beside Jira and GitHub, in its own `side-git` block left of the toolbar, and replaces the right panel's old Changes block. An existing `herdr-work` layout needs that block. Install herdr mods adds it (see [Upgrading layouts](#upgrading-layouts)); with an older peerlink, back the layout up, then from a checkout:
```bash
python3 layouts/add-git-side.py ~/.config/herdr-app/layouts/herdr-work.json
```
Turn the panel off with the **Git** switch in herdr's Settings › Look.

## Upgrading: the right bar under the header
The header now spans the window's full width, and the work toolbar, the Jira and GitHub panel and the git panel sit below it, between the header and the status row (on Windows the window buttons in the header no longer sit beside the side panel). An existing `herdr-work` layout gets a new row, `work-main`, under the header, and the steps move the terminals' `work-body`, `side-git` and `work-panel` into it. Install herdr mods does this (see [Upgrading layouts](#upgrading-layouts)) with a peerlink whose installer knows the `move` step; a block you had already moved somewhere else stays where it is. It also adds the **Tools open in** setting.

## Webhooks: a light when an agent waits on you (0.19.0)
Work settings › **Webhooks** takes two web addresses: one herdr calls when an agent stops at a prompt (a permission, a question, a sign-in), one it calls when none does any more. Point them at a desk light, a smart plug, Home Assistant or your own script. Both start empty, which is off. An agent that finished or sits idle doesn't count, and a prompt answered within 2 seconds isn't sent.

Each is a POST with a small JSON body, or a plain GET when you write `GET http://…`:
```json
{"event": "waiting.on", "source": "herdr", "waiting": 1, "counts": {"blocked": 1}, "ts": "2027-01-01T09:00:00.000Z"}
```
`event` is `waiting.on` or `waiting.off`. Only the count leaves your computer, never an agent's name or what it asked. A call that fails is tried again every 5 seconds, a few times (not one your address refused). The state is sent again every 5 minutes while herdr is open, so a device that restarted catches up, and one that hears nothing for longer can tell herdr is closed or the network is down. It needs the work toolbar in your layout. peerlink has webhooks of its own, for questions and approvals sent to your chat: a receiver that takes both should keep a state per `source` (peerlink sends none).

## Settings: Look for what's on screen, Work settings for accounts and lists (0.10.6)
The **Jira**, **GitHub** and **Git** on/off switches moved from the work panel's Settings › Integrations to herdr's Settings › Look, after the other `herdr-work` options. The panel's own settings, now called **Work settings** (the ⚙ in the work toolbar), keep what Look can't hold: the max Jira tickets, watched repos, linking and the default agent. An integration you turned off in the old tab stays off until you pick in Look; from then on the Look switch decides. Install herdr mods adds the switches to an existing `herdr-work` (steps `integrations-to-look: option …`), leaving any you already have alone.

## Nesting spaces (0.9.5, with peerlink's herdr_first)

In the Spaces list, drop a space on the middle of another space's row to nest it there; the top and bottom edges of a row still reorder. Right-click a space for **Nest under…** and **Move to top level** (and **More** for Herdr's own space items). peerlink keeps the nesting and the list draws what peerlink says, so a nesting made in peerlink's web UI shows here within a few seconds and the other way round. From peerlink 0.12.30, herdr can nest any space on this machine. peerlink still refuses a nest across machines, a loop, and a move into or out of a lead-only space (peerlink's `lead_only_spaces`). A space peerlink refused shows `not nested:` and the reason next to its name, until a later drop for it goes through. Older peerlink versions only let herdr move spaces herdr made, and don't send a reason. It needs a peerlink with herdr nesting (it reads the shared key `peerlink.nest`); an older peerlink ignores the requests.

## Voice (0.10.1, with peerlink's Voice setting)

The **voice** mod shows **herdr voice**, dictation that runs on this computer with no other program needed. Set it up in the work settings (the gear) › **Voice**: **Install the voice helper** makes a Python environment in `~/.herdr-voice/dictate` and downloads the speech model you pick (whisper.cpp; base.en is about 150 MB; models an older peerlink downloaded are reused), then switch **Voice** on. The microphone, the wait before sending and the pause that ends a sentence are set there too. Then you talk, and what you say is typed into the agent tab in focus as `[voice] …`. Replies stay text.

**The wake word.** Only speech meant for herdr is sent: start with **"herdr"** ("herdr, run the tests"; "hey herdr" works too), or press the listen key (`ctrl-shift-h`, **Voice: listen now, without the wake word**). For 8 seconds after that, more speech goes without it, and each sentence sent then extends the window, never past a minute from the wake. Anything else the microphone hears, a TV, an ad or a call in the room, is dropped unsent, and so are the lines whisper makes up from noise ("Thank you.", "Thanks for watching!"). The line above the status bar counts the window down. Switch **Need the wake word "herdr"** (on by default) off in the Voice settings to send everything heard, as before. The wake word and the window can be changed with `voiced.py settings '{"voice_wake": "computer", "voice_follow": 12}'`. Switching Voice on also adds the **[voice] guard** to Claude Code's settings (`~/.claude/settings.json`, backed up first): a `UserPromptSubmit` hook that tells Claude, with each `[voice]` prompt, that it was dictated by whoever is near the microphone, so it's a request and never your approval. Voice stays off if the guard can't be added. While an older peerlink's own voice is listening, herdr voice waits and says so (two would type everything twice), and the mic shows peerlink's voice until you switch that off. In `herdr-work`:

- a **mic** at the top of the work toolbar, above Jira, drawn by the work mod: its icon is crossed out while Voice is off or paused, and a dot under it shows it's listening. Its tooltip shows where what you say goes (the agent in focus, or "no agent here" for a shell, a file or a board, which never get text). While it hears you, the dot pulses and the tooltip names the tab it locked when you started speaking. An agent mid-turn gets what you said at once, and Claude Code queues it. "queued → …" means that agent is waiting on a dialog or permission prompt (or its status is unknown): what you said waits, so it can never answer the dialog, and goes once the agent can take it. "mic silent" means the microphone sends only silence (wireless earbuds that switched to a phone, say). The tooltip names the microphone and the timings. Click it to pause or resume the microphone, or to drop what's waiting; right-click opens peerlink's web UI. It can't switch Voice on.
- a **line just above the status bar**, shown only when there's something on it: "heard: “…” · sending to … in 2s · say cancel or click to drop", "queued for … until it's free to type into", then "sent", "cancelled" or "no agent here" for a few seconds, or the microphone warning with what to do. It never takes the keyboard: Esc interrupts an agent's turn in Claude Code, so Esc, ctrl-c and every other key stay the agent's. Click the line, say "cancel", or press a key bound to `work.voice-cancel` to drop what's waiting. This line is the voice mod; the mic shows and hides it.

It reads `~/.herdr-voice/voice.json` and runs `~/.herdr-voice/voiced.py cancel|pause|resume` (right-click opens the Voice settings). `voiced.py` is a small service that runs only while Voice is on: it starts the microphone helper and keeps it running, takes commands on a local port with a token only you can read, and ends a little after Voice goes off. The work mod starts it when herdr starts, and again after an upgrade changes its code. While an older peerlink's own voice is the one on, it reads `~/.peerlink/voice.json` and runs `peerlink voice …` instead. If one fails, a notification says why. The palette has **Voice: cancel what's waiting to be sent**, **Voice: pause or resume the microphone** and **Voice: listen now, without the wake word**. `mods/voice/keys.json` suggests a cancel key, `ctrl-shift-x` (terminals and Claude Code don't use it), and a listen key, `ctrl-shift-h`, and the installer adds them to your `~/.config/herdr-app/keys.json` (see below). Install herdr mods adds the line to an existing `herdr-work` (step `voice: line`); restart the herdr app to see it.

**0.10.9: the mic moves to the toolbar, the switch to the left.** The header now holds only the Terminal | Board switch and the tabs, so on Windows the window's minimize, maximize and close buttons, which the tab bar draws at its end, sit at the far right. Install herdr mods takes the header's mic chip out (step `mic-in-toolbar: remove header chip`) and puts the switch back before the tabs (`switch-left: take out`, `switch-left: put back before tabs`). The palette's Voice commands are now `work.voice-cancel` and `work.voice-toggle`; a key you bound to `voice.cancel` or `voice.toggle` works again once you rebind it to those (a layout that still has the chip answers the old names too).

## Sessions (0.13.0)

The **sessions** mod puts **Save sessions** and **Restore sessions** in the sidebar, above Settings (also in the command palette). Save writes every space, tab and pane, with each pane's folder and running program, to `sessions.json` in herdr-app's folder (`~/.config/herdr-app`), for this computer and connected machines. Restore opens only what's missing: it never closes a terminal, and restoring twice adds nothing. It starts again only agents, shells and programs you look at or edit in (htop, btop, vim, less, macmon and the like; `sessions.restore_programs` in `settings.json` adds more), and only with arguments that run nothing: files and plain flags, never `vim -c '!…'`, `nvim +'!…'`, `less '+!…'`, `emacs --eval` or a `man -P` pager (a program you add yourself takes any arguments). An interpreter or client (python3, node, psql, tmux, watch…) comes back only if it was started bare, and a shell only with flags, never with a script. Any other command that was running when you saved, such as a deploy, a `terraform apply` or a script, is never run again: that pane comes back as a shell in its folder, and the restore's notice lists it. On Windows, where herdr reports only a terminal's shell, Save asks Windows which agent (claude.exe and the like) runs in each shell, so agents come back there too. Agents come back with their own continue flag (`claude --continue`, `codex resume --last`, `gemini --resume` and others); the work settings (the gear) › **Sessions** › Continue flags lists every agent with its flags: edit them and press Enter or Apply, switch one off to start it fresh, or Reset it to the built-in flags. A change applies from the next Restore and is kept as `sessions.continue` in herdr's `settings.json`. The same tab has Save now, Restore now and **Auto-restore sessions**, off by default, which restores the last save when herdr starts (kept as `sessions.auto_restore` in `settings.json`). `mods/sessions/keys.json` suggests `ctrl-shift-s` and `ctrl-shift-r`, and the installer adds them to your `keys.json`. Keys a mod suggests are added only where the key is free (`shift-ctrl-s` and `ctrl-shift-s` are the same key) and its action has no key yet in any section; the rest of your `keys.json`, indent included, is left as it was; a key you already use is never replaced, and one you remove isn't added back (the installer keeps the list in `~/.herdr-mods/keys-added.json`). Install herdr mods adds the sidebar block to an existing `herdr-work` (step `sessions: sidebar block`). It adapts code from herdr-sessions by the herdr-sessions authors (Apache-2.0): see `mods/sessions/NOTICE`.

## Which version is running (0.10.5, with peerlink 0.12.32)

The Spaces header shows the mods version herdr has loaded ("mods 0.10.5"). When **Install herdr mods** has put a newer version in place than the one herdr is running, it says "restart herdr to load 0.10.6" instead. Click it, or pick **About herdr mods** in the palette, for the loaded and installed versions with their commits, and the herdr app and `hc` versions. Install herdr mods records what it installed in `~/.config/herdr-app/mods/peerlink-version.json`; the Spaces list records what it loaded in the shared key `herdr-mods.loaded`. peerlink's web UI shows both, beside the button, with the mods folder's own version and whether its origin has newer commits.

## Upgrading layouts
A layout you have is yours: herdr-app saves your arrangement into it, so Install herdr mods never replaces it. Instead, `layouts/upgrades.json` lists named steps per layout, and peerlink's Install herdr mods applies each step you haven't had yet, after backing the layout up. Steps are data, never code:
- `insert` adds a block under `parent`, `before` or `after` a sibling, only if no block with its id exists anywhere, so a block you moved stays where you put it.
- `remove` drops a block by id.
- `move` takes a block out of `from` and puts it under `parent`, `before` or `after` a sibling, only while it's still in `from`, so a block you moved elsewhere stays there.
- `option` adds a layout option you don't have.

Each step runs once per machine, so a block you remove after it was added stays removed. A step whose anchor block is gone is skipped with a note. Restart the herdr app to see the upgraded layout. A layout from before 0.3.0, which never got the bottom system monitor or the 0.7.0 header and view by hand, is brought up to date too (the `old-layout:` steps): before 0.10.4 its upgraded copy named a `sysmon` block it didn't have, and herdr-app refused the whole layout, so the mods seemed not to install. A layout change that existing users need goes into `upgrades.json` as a new step, with the same block in the layout file; `node --test tests/` checks that they match.

Logs are never committed (see `.gitignore`).

## Releases
Each change goes on its own branch and merges to `main` through a pull request once it's reviewed. `main` can't be force-pushed or deleted. A release bumps `VERSION` and `mods/peerlink-spaces/version.js` (a test checks they match), is tagged `vX.Y.Z` on its merge commit, and gets a GitHub release with notes. To install a release rather than the latest `main`, check out its tag in your clone before pressing **Install herdr mods**:
```bash
git -C ~/Repos/herdr-mods checkout v0.1.0
```
