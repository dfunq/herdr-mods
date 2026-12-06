// Voice: peerlink's dictation, shown in herdr. Two copies of this mod sit in the herdr-work layout:
//
// - the chip (no props), right of the Terminal | Board switch: whether Voice is listening, where what you say goes
//   (the agent tab in focus; while you speak, the tab locked when you started), pulsing while it hears you. A click
//   pauses or resumes the microphone, or cancels what's waiting to be sent. It never switches Voice on: that is done
//   in peerlink's web UI only.
// - the line ({"line": true}), just above the status bar, hidden until there's something to say:
//   "heard: “…” · sending to … in 2s · Esc cancels", then what happened. While something waits to be sent, and a
//   terminal had the keyboard, it holds the keyboard once, so Esc cancels it; any other key goes on to that terminal
//   and focus goes back there. A cmd or ctrl shortcut is never typed into the terminal: focus goes back and the app
//   gets it. With a file, a board or a form in focus it never takes the keyboard (the chip and the palette cancel).
//
// The state comes from ~/.peerlink/voice.json, which the peerlink daemon writes; actions run the peerlink command.
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { props, run, theme, focused, panes, home, exec, readTextFile, notify, checking, window, nextCommand } from "herdr";
import { parse, chip, line, focusTarget, holdStep, keyStep, RESULT_S } from "./state.js";

const LINE_BLOCK = "voice-status";
const statePath = () => `${home()}/.peerlink/voice.json`;
const peerlink = (...args) => exec(`${home()}/.peerlink/bin/peerlink`, ["voice", ...args], { timeout: 15000 }).catch(() => null);
const now = () => Date.now() / 1000;

export default class Voice extends View {
  init(_props, cx) {
    this.isLine = Boolean(props()?.line);
    this.raw = "";
    this.v = {};
    this.shown = null; // the chip: whether it last showed the line block
    this.held = null; // the line: {id, pane, terminal} while it holds the keyboard
    this.released = null; // the line: the id it last gave the keyboard back for, never taken again
    this.handle = cx.focus_handle();
    if (checking()) return;
    this.read(cx);
    // The palette's Voice commands (and any key bound to voice.cancel or voice.toggle) reach the chip.
    if (!this.isLine) cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "cancel") peerlink("cancel");
        else if (c === "toggle") peerlink(this.v.paused ? "resume" : "pause");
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
      const text = (await readTextFile(statePath())) || "";
      const counting = this.isLine && this.v.pending;
      if (text === this.raw && !counting && !this.recent()) return;
      this.raw = text;
      this.v = parse(text);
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

  click() {
    const v = this.v, c = chip(v, null);
    if (c.mode === "pending") peerlink("cancel");
    else if (c.mode === "paused") peerlink("resume");
    else if (["listening", "hearing", "starting", "error"].includes(c.mode)) peerlink("pause");
    else notify({ title: "Voice", body: c.tip, level: "info" });
  }

  renderChip() {
    const t = theme(), f = focused();
    const c = chip(this.v, focusTarget(f, panes()));
    const live = ["listening", "hearing", "pending"].includes(c.mode);
    const color = c.mode === "error" ? t.blocked : live ? t.accent : t.muted;
    const dot = div().w(7).h(7).rounded(4).flex_none().bg(c.mode === "hearing" ? t.blocked : t.accent)
      .when(c.pulse, el => el.loop("opacity", { from: 0.3, to: 1, period: 900 }));
    return h_flex().id("voice-chip-root").size_full().pr(10).items_center().justify_end().bg(t.chrome).border_b(1).border_color(t.border)
      .child(h_flex().id("voice-chip").h(26).max_w_full().px(8).gap(6).items_center().rounded(6).border(1)
        .border_color(c.mode === "hearing" ? t.accent : t.border)
        .text_size(12).text_color(live ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .tooltip(c.tip)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(() => this.click())
        .child(svg(`mods/voice/icons/${c.icon}.svg`).w(14).h(14).flex_none().text_color(color))
        .when(live, el => el.child(dot))
        .child(div().min_w(0).truncate().child(c.label)));
  }

  // While something waits to be sent, the line holds the keyboard, so Esc reaches it and not the agent (holdStep).
  hold(l) {
    const step = holdStep({ held: this.held, released: this.released }, l, l?.wantsKeys && !this.held ? focused() : null);
    this.held = step.held;
    this.released = step.released;
    if (step.action === "grab") this.handle.focus();
    else if (step.action === "release") this.refocus(step.to);
  }

  giveBack() {
    const h = this.held;
    if (!h) return;
    this.held = null;
    this.released = h.id;
    this.refocus(h);
  }

  // Back to the terminal it was taken from, only while the line still has the keyboard: if you clicked somewhere
  // else meanwhile, focus stays there.
  refocus(h) {
    if (!h || !this.handle.is_focused()) return;
    if (h.pane) run("pane.focus", { pane: h.pane });
    else if (h.terminal) run("pane.focus", { terminal: h.terminal });
  }

  // keyStep: true when the line used the key (the event stops here).
  key(e) {
    const step = keyStep(this.held, e);
    if (step.action === "pass") return false;
    if (step.action === "cancel") peerlink("cancel");
    this.giveBack();
    if (step.action === "forward") run("terminal.send_key", { keys: step.keys, terminal: step.terminal });
    return step.action !== "release";
  }

  renderLine() {
    const t = theme(), l = line(this.v, now());
    if (!checking()) this.hold(l);
    const color = !l ? t.muted : l.kind === "warn" ? t.blocked : l.kind === "ok" ? t.done : l.kind === "pending" ? t.foreground : t.muted;
    return h_flex().id("voice-line").size_full().px(12).gap(8).items_center().bg(t.chrome).border_t(1).border_color(t.border)
      .track_focus(this.handle)
      .on_key_down((e, cx) => { if (this.key(e)) cx.stop_propagation(); cx.notify(); })
      .text_size(12).text_color(color)
      .child(svg("mods/voice/icons/mic.svg").w(13).h(13).flex_none().text_color(l?.kind === "pending" ? t.accent : t.muted))
      .child(div().min_w(0).flex_1().truncate().child(l ? l.text : ""))
      .when(l?.kind === "pending", el => el.child(div().id("voice-cancel").flex_none().px(6).rounded(4).text_color(t.muted)
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => { peerlink("cancel"); this.giveBack(); })
        .child("Cancel")));
  }

  render() {
    return this.isLine ? this.renderLine() : this.renderChip();
  }
}
