// Voice: herdr voice's dictation (~/.herdr-voice, run by voiced.py; or an older peerlink's own while that one is on), shown in herdr. In the herdr-work layout the mic is at the top of the work toolbar
// (mods/work/main.js, micButton), which also shows and hides the line below; this mod draws the line. A layout from
// before 0.10.9 that still has the header chip keeps working:
//
// - the chip (no props), formerly right of the Terminal | Board switch: whether Voice is listening, on which microphone,
//   where what you say goes (the agent tab in focus; while you speak, the tab locked when you started), pulsing
//   while it hears you, and a warning when the microphone sends only silence. A click pauses or resumes the
//   microphone, or drops what's waiting to be sent. A right-click opens the Voice settings (the work settings, or
//   peerlink's web UI for its own voice), where Voice, the microphone and the timings are set: the chip never
//   switches anything on.
// - the line ({"line": true}), just above the status bar, hidden until there's something to say:
//   "heard: “…” · sending to … in 2s · say cancel or click to drop", "queued for … until it's free to type into", what happened, or the
//   microphone warning. It never takes the keyboard: Esc, ctrl-c and every other key stay the agent's. Click it to
//   drop what's waiting, or bind a key to work.voice-cancel (mods/voice/keys.json suggests ctrl-shift-x). The palette's
//   Voice commands go to the work toolbar; a chip, where there still is one, also answers voice.cancel and voice.toggle.
//
// The state comes from ~/.herdr-voice/voice.json (or ~/.peerlink/voice.json: source.js); actions run voiced.py there.
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { props, run, theme, focused, panes, home, exec, readTextFile, notify, checking, window, nextCommand, openOverlay } from "herdr";
import { parse, chip, line, focusTarget, RESULT_S } from "./state.js";
import { runPeerlink } from "./peerlink.js";
import { pickSource, herdrStatePath, peerlinkStatePath, runVoice, PEERLINK } from "./source.js";

const LINE_BLOCK = "voice-status";
const onWindows = () => { try { const p = window()?.platform; if (p) return p === "windows"; } catch {} return /^[a-z]:[\\/]|\\/i.test(home() || ""); };
const herdr = { exec, readTextFile, notify, home, windows: onWindows };
const peerlinkRun = (args, timeout) => runPeerlink(herdr, args, { timeout, title: "Voice" });
const readOr = async path => { try { return (await readTextFile(path)) || ""; } catch { return ""; } };
const now = () => Date.now() / 1000;

export default class Voice extends View {
  init(_props, cx) {
    this.isLine = Boolean(props()?.line);
    this.raw = "";
    this.v = {};
    this.source = "herdr";
    this.shown = null; // the chip: whether it last showed the line block
    if (checking()) return;
    cx.spawn(async (cx) => { herdr.sleep = ms => cx.sleep(ms); }); // postVoice's timeout: herdr-app has no setTimeout
    this.read(cx);
    // The palette's Voice commands (and any key bound to voice.cancel, voice.toggle or voice.listen) reach the chip.
    if (!this.isLine) cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "cancel") this.act("cancel");
        else if (c === "toggle") this.act(this.v.paused ? "resume" : "pause");
        else if (c === "listen") this.act("listen");
        cx.notify();
      }
    });
    // Fast while Voice is on (a 2 s window wants a live countdown), slow while it's off.
    cx.timer.every(250, (cx) => {
      if (window() && window().visible === false) return;
      if (!this.v.on && (this.tick = (this.tick || 0) + 1) % 12) return;
      this.read(cx);
    });
  }

  read(cx) {
    cx.spawn(async (cx) => {
      const picked = pickSource(await readOr(herdrStatePath(home(), onWindows())), await readOr(peerlinkStatePath(home())));
      const text = picked.source + picked.text;
      this.source = picked.source;
      const counting = this.isLine && this.v.pending;
      if (text === this.raw && !counting && !this.recent()) return;
      this.raw = text;
      this.v = { ...parse(picked.text), source: picked.source };
      if (!this.isLine) this.showLine();
      cx.notify();
    });
  }

  recent() {
    const last = this.v.last;
    return Boolean(last && now() - (last.at || 0) < RESULT_S + 1);
  }

  // The chip shows the line block while there's something on it, and hides it after.
  showLine() {
    const want = Boolean(line(this.v, now()));
    if (want === this.shown) return;
    this.shown = want;
    run(want ? "layout.show" : "layout.hide", { id: LINE_BLOCK });
  }

  act(what) { return runVoice(herdr, this.source, [what]); }

  // The Voice settings: the work settings' Voice tab, or peerlink's web UI for its own voice.
  openSettings() {
    if (this.source === PEERLINK) peerlinkRun(["web"], 60000);
    else openOverlay({ mod: "work", props: { ghSettings: true, tab: "voice" }, kind: "dialog", width: 560, height: 640 });
  }

  click() {
    const v = this.v, c = chip(v, null);
    if (c.mode === "pending") this.act("cancel");
    else if (c.mode === "paused") this.act("resume");
    else if (c.mode === "queued") this.act("cancel");
    else if (["listening", "hearing", "starting", "error", "warn"].includes(c.mode)) this.act("pause");
    else notify({ title: "Voice", body: c.tip, level: "info" });
  }

  renderChip() {
    const t = theme(), f = focused();
    const c = chip(this.v, focusTarget(f, panes()));
    const live = ["listening", "hearing", "pending", "queued"].includes(c.mode);
    const color = c.mode === "error" || c.mode === "warn" ? t.blocked : live ? t.accent : t.muted;
    const dot = div().w(7).h(7).rounded(4).flex_none().bg(c.mode === "hearing" ? t.blocked : t.accent)
      .when(c.pulse, el => el.loop("opacity", { from: 0.3, to: 1, period: 900 }));
    return h_flex().id("voice-chip-root").size_full().pr(10).items_center().justify_end().bg(t.chrome).border_b(1).border_color(t.border)
      .child(h_flex().id("voice-chip").h(26).max_w_full().px(8).gap(6).items_center().rounded(6).border(1)
        .border_color(c.mode === "hearing" ? t.accent : t.border)
        .text_size(12).text_color(live ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .tooltip(c.tip)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openSettings(); })
        .on_click(() => this.click())
        .child(svg(`mods/voice/icons/${c.icon}.svg`).w(14).h(14).flex_none().text_color(color))
        .when(live, el => el.child(dot))
        .child(div().min_w(0).truncate().child(c.label)));
  }

  renderLine() {
    const t = theme(), l = line(this.v, now());
    const color = !l ? t.muted : l.kind === "warn" ? t.blocked : l.kind === "ok" ? t.done : l.kind === "pending" ? t.foreground : t.muted;
    return h_flex().id("voice-line").size_full().px(12).gap(8).items_center().bg(t.chrome).border_t(1).border_color(t.border)
      .when(Boolean(l?.cancels), el => el.cursor_pointer().on_click(() => this.act("cancel")))
      .text_size(12).text_color(color)
      .child(svg("mods/voice/icons/mic.svg").w(13).h(13).flex_none().text_color(l?.kind === "pending" ? t.accent : t.muted))
      .child(div().min_w(0).flex_1().truncate().child(l ? l.text : ""))
      .when(Boolean(l?.cancels), el => el.child(div().id("voice-cancel").flex_none().px(6).rounded(4).text_color(t.muted)
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .child("Cancel")));
  }

  render() {
    return this.isLine ? this.renderLine() : this.renderChip();
  }
}
