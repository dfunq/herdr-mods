// Copyright 2026 the herdr-sessions authors (maboch/herdr-sessions, mods/sessions-chrome/main.js)
// Licensed under the Apache License, Version 2.0: see LICENSE.apache-2.0 and NOTICE in this folder.
// Modified for herdr-mods: only the session rows are kept, as their own sidebar block (`sessions`,
// above herdr's own footer) instead of a copy of workspace-chrome. The auto-restore switch moved
// to the work settings' Sessions tab, which sends this mod `auto-on` / `auto-off`.
//
// Save sessions and Restore sessions in the sidebar. The block also runs the
// one auto-restore when Herdr starts, and answers the commands:
//   sessions.save, sessions.restore (keys.json suggests ctrl-shift-s, ctrl-shift-r: merge it
//   into herdr-app's keys.json to use them, as with the voice mod's),
//   sessions.auto-on, sessions.auto-off, sessions.auto (toggle),
//   sessions.continue (applies shared sessions.continue_edit: an agent's continue flags).
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, shared, setShared, layout, nextCommand, checking } from "herdr";
import { autoRestore, autoRestoreEnabled, editContinue, publishContinue, saveSession, restoreSession, sessionSummary, setAutoRestore } from "./sessions.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

export default class Sessions extends View {
  init(_props, cx) {
    if (checking()) return;
    setShared("sessions.busy", null);
    cx.spawn(async (cx) => {
      const on = await autoRestoreEnabled();
      setShared("sessions.auto_restore", on);
      const summary = await sessionSummary();
      setShared("sessions.saved_at", summary?.saved_at ?? null);
      await publishContinue();
      cx.notify();
      if (on) await autoRestore(cx);
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "save") await saveSession(cx);
        else if (command === "restore") await restoreSession({ cx });
        else if (command === "auto") await setAutoRestore(shared("sessions.auto_restore") !== true);
        else if (command === "auto-on") await setAutoRestore(true);
        else if (command === "auto-off") await setAutoRestore(false);
        else if (command === "continue") {
          const edit = shared("sessions.continue_edit");
          setShared("sessions.continue_edit", null);
          await editContinue(edit);
        }
        cx.notify();
      }
    });
  }

  render() {
    const t = theme();
    const collapsed = narrow();
    const busy = shared("sessions.busy");
    const savedAt = Number(shared("sessions.saved_at")) || null;
    const spinner = () => svg("mods/sessions/icons/spinner.svg").size(14).flex_none().text_color(t.working).spin(900);
    const row = (id, icon, label, action, tip) => {
      const spinning = busy === id;
      return h_flex().id(id).h(28).px(8).gap(9).items_center().rounded(8)
        .when(collapsed, el => el.w(32).px(0).justify_center())
        .tooltip(tip)
        .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .on_click(action)
        .child(spinning ? spinner() : svg(`mods/sessions/icons/${icon}.svg`).size(14).flex_none())
        .when(!collapsed, el => el.child(div().flex_1().min_w(0).truncate().child(label)));
    };
    const savedHint = savedAt ? `Last saved ${new Date(savedAt).toLocaleString()}` : "No saved session yet";
    return v_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).px(8).pt(4).text_size(13)
      .when(collapsed, el => el.px(0).items_center())
      .child(row("save", "save-session", busy === "save" ? "Saving…" : "Save sessions",
        (_e, cx) => saveSession(cx), "Save every space, tab and running program"))
      .child(row("restore", "restore-session", busy === "restore" ? "Restoring…" : "Restore sessions",
        (_e, cx) => restoreSession({ cx }), `${savedHint}. Opens only what's missing`));
  }
}
