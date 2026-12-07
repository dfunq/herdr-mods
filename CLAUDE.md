# herdr-mods — notes for agents working on this repo

The README covers what's here and how users install it. This file is the handoff for changing and releasing it.

**This repo is public.** Nothing committed may name a real person, company, machine, home folder, Jira site, project or ticket key, peerlink agent or space, including in commit messages and release notes. The one exception is the credit an outside project's license requires for code adapted from it (its copyright headers, NOTICE and license file, as in `mods/git/`): keep those exactly as that project wrote them. Nothing org-specific may be hardcoded: the Jira site (from the user's own twg login), project keys (the panel's link keys, shared state `link.keys`, which also scope the Sprint tab) and the default agent (shared `jira.send.agent`, else the first live agent) all come from the user's own settings. Before every push: `git grep -niE '<the names you know from this machine>'` and `git log -1 --format=%an`.

**No ticket keys anywhere.** A tracker key (`ABC-123`) in a commit subject, PR title, branch name, release note, comment or doc names a private project. Check before every push:

```bash
git grep -nE '(^|[^A-Za-z0-9])[A-Z][A-Z0-9]+-[0-9]+' -- ':!CLAUDE.md' | grep -v 'ABC-123'
git log origin/main..HEAD --format=%s | grep -E '[A-Z][A-Z0-9]+-[0-9]+'
```

Both must print nothing. (`ABC-123` is the made-up placeholder the panel shows; macOS `grep` has no `\b`, hence the longer pattern.) Say what changed instead: "the comment box opens in PR dialogs", not "(ABC-720)".

## What's in it

- `mods/work/`: the **work** herdr-app mod (Jira panel, GitHub tab, Send to agent, a button that opens peerlink's web UI). It was called `jira` before 0.1.0. Kept on purpose so existing installs carry over: the `~/.herdr-jira/` data folder (`stt.py`, logs), the `enabled("jira")` integration toggle, and the `jira.*` shared-state keys. The mod's own ids (`openOverlay({mod: "work"})`, `mods/work/...` asset paths) must match the folder name. Its layout block is `work-panel`, not `work`: `work` is herdr's middle column, and reusing it broke drag-resize, so `layout.resize` targets `work-panel`.
- `mods/git/`: the **git** mod, in the layout's `side-git` block beside the work toolbar (the work mod shows and hides it). Git parsing (`parse.js`), lane layout (`lanes.js`) and every write (`ops.js`: `perform()` checks HEAD, then runs) are pure modules tested in `tests/git-*.test.mjs` against real git in temp repos; `main.js` is the view. It adapts Apache-2.0 code: keep the copyright headers, `NOTICE` and `LICENSE.apache-2.0` in that folder.
- `layouts/herdr-work.json`: the layout, with peerlink's `peerlink-spaces` and `peerlink-agents` panels and the `work` block. A change existing users need also goes into `layouts/upgrades.json` as a new named step (never rename or reorder old ones: their names are what's recorded as applied). `tests/upgrades.test.mjs` checks each step matches the layout. The `add-*.py` scripts are the manual route for an older peerlink.
- `mods/peerlink-spaces/` and `mods/peerlink-space-menu/`: the Spaces list and its right-click menu. The Spaces header also shows the mods version: `version.js` is what's loaded, peerlink's Install herdr mods writes what's installed to `mods/peerlink-version.json` in herdr-app's folder, and the list records what it loaded in the shared key `herdr-mods.loaded` for peerlink's web UI (`modsversion.js`, tested in `tests/version.test.mjs`). Nesting comes from peerlink's `~/.peerlink/herdr-tree.json` (`parents`); a drop on a row's middle, **Nest under…** or **Move to top level** sets the shared key `peerlink.nest` (`{space id: {parent, at}}`), which herdr-app saves to `shared.json` and peerlink reads, applies within its rules and writes back to the tree file. A refused request comes back as `refused: {space id: {why, parent, at}}` in the tree file, and the row shows the reason until a later request for that space applies. Never write `parents` yourself: peerlink is the source of truth.
- `mods/work/twg.js`: every Jira call, through Atlassian's `twg` CLI and the user's own login (no tokens kept here). Only free commands, never ones that use Rovo Credits. Each command runs once: a timed-out write is never retried.
- `mods/voice/`: peerlink's dictation in herdr. In `herdr-work` the mic is drawn by the work toolbar (`mods/work/main.js`, `micButton`, which also shows and hides the line); the voice mod draws the "heard" line (`voice-status`, `{"line": true}`). The mod's chip copy (no props) stays for layouts from before 0.10.9. `state.js` is copied byte for byte to `mods/work/voice-state.js` (a mod loads only its own folder), checked by `tests/voice.test.mjs`. The state is `~/.peerlink/voice.json`, written by the peerlink daemon; actions run `peerlink voice ...`. The pure logic is in `state.js`, tested in `tests/voice.test.mjs`. `herdr-app check` takes no props: to check the line copy, check a scratch copy with `isLine` forced true.
- `_home/.herdr-jira/`: `stt.py` (dictation), copied to the user's home.
- `plugins/agent-model/`: a plugin for the **herdr terminal app** (not herdr-app) that shows `$model`/`$effort` sidebar tokens. Opt-in.

## How it gets installed

- **Mods, layouts, `_home`:** peerlink's web UI, Settings → herdr app → **Install herdr mods**, copying from the clone named in `herdr_mods_source`. Only the owner's browser can press it; agents can't. It copies `mods/<name>/`, adds a layout only if that file doesn't exist yet (herdr-app saves the user's arrangement into it) and otherwise applies the steps in `layouts/upgrades.json` it hasn't applied there yet (data only; see the README's Upgrading layouts), copies `_home/.herdr-*`, backs up what it replaces to `~/.peerlink/backups/`, and **never deletes**: a renamed mod or layout leaves the old one behind (see the README's upgrade section). It never copies `plugins/`, logs or `jsconfig.json`.
- **plugins/agent-model:** `herdr plugin install dfunq/herdr-mods/plugins/agent-model --ref vX.Y.Z`. A local folder is added with `herdr plugin link` and removed with `unlink` (not `uninstall`). herdr runs a plugin's `[[startup]]` command only when the herdr server starts, so after installing, either restart herdr or start `model.py --watch` yourself with herdr's plugin env (`HERDR_PLUGIN_ID`, `HERDR_PLUGIN_STATE_DIR`, `HERDR_PLUGIN_ROOT`, `HERDR_BIN_PATH`, `HERDR_SOCKET_PATH`); otherwise the next herdr start runs a second watcher. Test an unreleased branch with `--ref <branch>`, and invoke its action with `herdr plugin action invoke refresh --plugin herdr-mods.agent-model`.

## Shipping a change

1. Branch off `main` (name it after the change, not a ticket key), commit, push, open a PR. **Push only from the Mac.** No agent pushes or opens a PR from Windows, where `gh` is signed in as a different account. If a Windows test needs a code change, write it out with `git format-patch -1 -o <folder>` and hand the patch back to the Mac. **Push to this repo, never a fork**: check `gh api user --jq .login` is the repo owner first. A PR from a fork shows that other account on a public repo; before merging, `gh pr view N --json headRepositoryOwner` must be the owner, or push the commit to a branch here and re-open it. `main` has a ruleset: no force push, no deletion. Every PR gets an independent review before merge.
2. Bump `VERSION` and `mods/peerlink-spaces/version.js` in the PR (`tests/version.test.mjs` checks they match; that file changing is what makes herdr-app reload the Spaces list, so the version it reports as loaded is the code it runs), and `version` in a plugin's `herdr-plugin.toml` when the plugin changed.
3. Merge, then tag and release the merge commit:
   ```bash
   git tag -a vX.Y.Z -m vX.Y.Z && git push origin vX.Y.Z
   gh release create vX.Y.Z --title X.Y.Z --notes "<what changed for users>"
   ```
4. There's no CI. Check the JS with `node --input-type=module --check < mods/work/main.js` (and `github.js`, `twg.js`), and Python with `python3 -m py_compile`. The twg adapter has tests (`node --test tests/`, Node 22.15+). The agent-model plugin has tests, Windows branches included: `python3 -m unittest discover -s plugins/agent-model`.
5. Live-checking a mod change needs Install herdr mods pressed by the owner, or a copy into `~/.config/herdr-app/mods/work/` for a quick look. A later install overwrites that copy.
