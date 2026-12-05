// System monitor: this computer's CPU %, memory used/total and GPU % (with GPU memory where the
// platform reports it). One reader process every 2 seconds, none while the window is hidden.
// Two layout slots (above the spaces, or at the bottom) and a layout option picks one.
// A System | Claude switch on top swaps in the Claude account's usage against its limits
// (5-hour and 7-day percent used, and when each resets), read once a minute while shown.
// See usage.js for where that comes from. The choice is remembered.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, theme, checking, window, home, readTextFile, run, layoutOptions, props } from "herdr";
import { USAGE_URL, USAGE_HEADERS, KEYCHAIN_ARGS, tokenFrom, parseUsage, parseCache, accountOf, span } from "./usage.js";
import { MAC_SCRIPT, parseMac, LINUX_SCRIPT, parseLinux, WIN_COUNTERS, NVIDIA_ARGS, parseTypeperf, parseNvidia, blank, gb } from "./read.js";

const TICK = 2000;
// The layout block's height open, and folded to just the System | Usage switch.
const OPEN_PX = 90, FOLDED_PX = 34;
const USAGE_EVERY = 300000;    // the usage endpoint, at most every 5 minutes while the Usage view is shown (it rate-limits)
const USAGE_BACKOFF = 600000;  // after it failed (offline, rate-limited, signed out)

export default class SysMon extends View {
  // The layout has two slots, above the spaces (props.position "top") and at the bottom; the
  // "System Monitor and Usage position" option shows one. Only the shown one reads.
  init(_props, cx) {
    this.pos = props()?.position === "top" ? "top" : "bottom";
    this.id = this.pos === "top" ? "sysmon-top" : "sysmon";
    this.r = blank();
    this.busy = false;
    this.n = 0;
    this.cpuTicks = null;
    this.winMem = null;
    try { this.view = localStorage.getItem("sysmon.view") === "claude" ? "claude" : "system"; } catch { this.view = "system"; }
    this.u = null;          // { five, week, at, live }
    this.uNote = null;      // why the reading isn't live, if it isn't
    this.uNext = 0;         // when to ask again
    // The last good usage reading outlives a reload, so a reload doesn't ask again (the endpoint rate-limits).
    try {
      const kept = JSON.parse(localStorage.getItem("sysmon.usage") || "null");
      if (kept?.u) { this.u = { ...kept.u, live: false }; this.uNext = (kept.at || 0) + USAGE_EVERY; }
    } catch {}
    try { this.folded = localStorage.getItem("sysmon.folded") === "1"; } catch { this.folded = false; }
    if (checking()) return;
    if (this.folded) run("layout.resize", { id: this.id, px: FOLDED_PX });
    // Who's signed in, on load too: a kept reading means no fetch for a while.
    cx.spawn(async cx => { this.account = accountOf(await readTextFile(`${home()}/.claude.json`).catch(() => "") ?? ""); cx.notify(); });
    cx.timer.every(TICK, (cx) => this.tick(cx));
    this.tick(cx);
  }

  tick(cx) {
    // Hidden, minimized or covered: skip the read; the next tick after it shows again resumes.
    if (this.busy || this.folded || !this.on || window()?.visible === false) return;
    if (this.view === "claude") {
      // The countdowns move between reads, so redraw anyway.
      if (Date.now() < this.uNext) { cx.notify(); return; }
      this.busy = true;
      cx.spawn(async (cx) => {
        try { await this.readUsage(cx); } catch {} finally { this.busy = false; }
        cx.notify();
      });
      return;
    }
    this.busy = true;
    cx.spawn(async (cx) => {
      try { await this.read(); } catch {} finally { this.busy = false; }
      cx.notify();
    });
  }

  active() {
    const o = layoutOptions();
    return o.system_monitor !== false && (o.system_monitor_position ?? "bottom") === this.pos;
  }

  // The other slot may have folded or switched view while this one was hidden.
  sync() {
    try {
      this.folded = localStorage.getItem("sysmon.folded") === "1";
      this.view = localStorage.getItem("sysmon.view") === "claude" ? "claude" : "system";
      // And its usage reading, so moving it doesn't ask the rate-limited endpoint again.
      const kept = JSON.parse(localStorage.getItem("sysmon.usage") || "null");
      if (kept?.u && (kept.at || 0) + USAGE_EVERY > this.uNext) { this.u = { ...kept.u, live: false }; this.uNext = (kept.at || 0) + USAGE_EVERY; }
    } catch {}
  }

  // Fold to the switch alone, or open again (picking System or Usage while folded opens it too).
  fold(on, cx) {
    this.folded = on;
    try { localStorage.setItem("sysmon.folded", on ? "1" : "0"); } catch {}
    // Both slots, so moving it keeps the fold.
    for (const id of ["sysmon", "sysmon-top"]) run("layout.resize", { id, px: on ? FOLDED_PX : OPEN_PX });
    cx.notify();
    if (!on) this.tick(cx);
  }

  show(view, cx) {
    if (this.folded) this.fold(false, cx);
    if (this.view === view) return;
    this.view = view;
    try { localStorage.setItem("sysmon.view", view); } catch {}
    if (!this.u) this.uNext = 0;
    cx.notify();
    this.tick(cx);
  }

  // The login Claude Code keeps: the macOS keychain, else its credentials file. The token stays
  // in this function's locals for one request.
  async token() {
    const now = Date.now();
    if (window()?.platform === "macos") {
      const r = await exec("/usr/bin/security", KEYCHAIN_ARGS, { timeout: 10000 }).catch(() => null);
      const t = tokenFrom(r?.stdout, now);
      if (t) return t;
    }
    return tokenFrom(await readTextFile(`${home()}/.claude/.credentials.json`).catch(() => null), now);
  }

  async readUsage(cx) {
    this.uNext = Date.now() + USAGE_BACKOFF;
    const cfg = await readTextFile(`${home()}/.claude.json`).catch(() => null) ?? "";
    this.account = accountOf(cfg);
    const tok = await this.token();
    if (tok) {
      try {
        const res = await Promise.race([
          fetch(USAGE_URL, { headers: { ...USAGE_HEADERS, Authorization: `Bearer ${tok}` } }),
          cx.sleep(15000).then(() => { throw new Error("timeout"); }),
        ]);
        // herdr's fetch has no redirect option: an answer from anywhere but api.anthropic.com is dropped.
        if (res.url && new URL(res.url).origin !== new URL(USAGE_URL).origin) throw new Error("redirected");
        const u = res.ok ? parseUsage(await res.json(), Date.now()) : null;
        if (u) {
          this.u = { ...u, live: true }; this.uNote = null; this.uNext = Date.now() + USAGE_EVERY;
          try { localStorage.setItem("sysmon.usage", JSON.stringify({ u, at: Date.now() })); } catch {}
          return;
        }
        this.uNote = res.status === 429 ? "rate-limited" : res.status === 401 ? "sign in to Claude Code" : `error ${res.status}`;
      } catch { this.uNote = "offline"; }
    } else this.uNote = "sign in to Claude Code";
    // Claude Code's own cache, if it's newer than what's shown.
    const c = parseCache(cfg, Date.now());
    if (c && (!this.u || (c.at ?? 0) > (this.u.at ?? 0))) this.u = { ...c, live: false };
  }

  async read() {
    const os = window()?.platform;
    const run = (cmd, args) => exec(cmd, args, { timeout: 10000 }).then(r => r.stdout || "", () => "");
    if (os === "macos") {
      this.r = parseMac(await run("/bin/sh", ["-c", MAC_SCRIPT]));
    } else if (os === "linux") {
      const { reading, cpuTicks } = parseLinux(await run("/bin/sh", ["-c", LINUX_SCRIPT]), this.cpuTicks);
      if (reading.cpu == null && this.cpuTicks) reading.cpu = this.r.cpu;
      this.cpuTicks = cpuTicks;
      this.r = reading;
    } else if (os === "windows") {
      // Total memory doesn't change: ask once. Then CPU/RAM and the GPU take turns, one process a tick.
      if (this.winMem == null) {
        const out = await run("powershell", ["-NoProfile", "-NonInteractive", "-Command", "(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory"]);
        this.winMem = Number(out.trim()) || 0;
        return;
      }
      if (this.n++ % 2 === 0) {
        const t = parseTypeperf(await run("typeperf", ["-sc", "1", ...WIN_COUNTERS]), this.winMem || null);
        this.r = { ...this.r, cpu: t.cpu, memUsed: t.memUsed, memTotal: t.memTotal };
      } else {
        const g = parseNvidia(await run("nvidia-smi", NVIDIA_ARGS));
        this.r = { ...this.r, gpu: g.gpu ?? null, vramUsed: g.vramUsed ?? null, vramTotal: g.vramTotal ?? null };
      }
    }
  }

  row(id, label, pct, value) {
    const t = theme();
    const fill = pct == null ? null : pct >= 90 ? t.ansi1 : pct >= 70 ? t.ansi3 : t.accent;
    return h_flex().id(id).gap(8).items_center().h(14)
      .child(div().w(30).flex_none().text_color(t.dim).child(label))
      .child(div().flex_1().h(4).rounded(2).bg(t.raised)
        .when(fill != null, el => el.child(div().h_full().w(`${Math.max(2, Math.round(pct))}%`).rounded(2).bg(fill))))
      .child(div().w(84).flex_none().text_right().text_color(pct == null ? t.dim : t.muted).truncate().child(value));
  }

  // The System | Usage switch.
  // How old the usage reading is, or why there's none ("" while it's fresh).
  note() {
    if (this.view !== "claude") return "";
    const age = this.u?.at == null ? null : Date.now() - this.u.at;
    if (this.uNote && !this.u) return this.uNote;
    if (this.uNote || (age != null && age > 3 * USAGE_EVERY)) return `${age == null ? "" : span(age) + " ago"}${this.uNote ? ` · ${this.uNote}` : ""}`;
    return "";
  }

  header() {
    const t = theme();
    // A small two-part switch, like the header's Terminal | Board: icon and label per side, a line between.
    const tab = (id, icon, label) => {
      const on = this.view === id;
      return h_flex().id(`v-${id}`).h_full().px(6).gap(4).items_center().cursor_pointer()
        .text_color(on ? t.foreground : t.dim).when(on, el => el.bg(t.selected))
        .hover(s => s.bg(on ? t.selected : t.hover).text_color(t.foreground))
        .on_click((_e, cx) => this.show(id, cx))
        .child(svg(`mods/sysmon/icons/${icon}.svg`).w(11).h(11).flex_none().text_color(on ? t.accent : t.dim))
        .child(label);
    };
    // Above the readings, centered.
    // The chevron at the right folds the readings away and brings them back.
    return h_flex().id("foot").relative().w_full().pb(4).justify_center().items_center().text_size(10)
      .child(h_flex().h(18).flex_none().rounded(5).border(1).border_color(t.border).overflow_hidden()
        .child(tab("system", "system", "System"))
        .child(div().w(1).h_full().bg(t.border))
        .child(tab("claude", "usage", "Usage")))
      .child(div().id("fold").absolute().right(-3).top(0).w(18).h(18).flex().items_center().justify_center().rounded(5)
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => this.fold(!this.folded, cx))
        .child(svg(`mods/sysmon/icons/chevron-${this.folded ? "up" : "down"}.svg`).w(12).h(12).text_color(t.muted)));
  }

  usageRow(id, label, w) {
    const now = Date.now();
    if (!w) return this.row(id, label, null, this.u ? "n/a" : "…");
    if (w.resetsAt != null && w.resetsAt <= now) return this.row(id, label, null, "reset");
    const v = w.pct == null ? "n/a" : `${Math.round(w.pct)}%${w.resetsAt == null ? "" : ` · ${span(w.resetsAt - now)}`}`;
    return this.row(id, label, w.pct, v);
  }

  render() {
    const t = theme(), r = this.r;
    // layoutOptions() is read here; tick goes by the last render. Shown again: catch up with the other slot.
    const on = this.active();
    if (on && this.on === false) this.sync();
    this.on = on;
    // The System | Usage switch on top, then the readings; in Usage, the signed-in account last.
    const root = v_flex().id("root").size_full().justify_start().pt(8).px(16).gap(2).when(this.pos === "top", el => el.border_b(1)).when(this.pos !== "top", el => el.border_t(1)).border_color(t.border).text_size(11).text_color(t.foreground)
      .child(this.header());
    if (this.folded) return root;
    if (this.view === "claude")
      return root.child(this.usageRow("five", "5h", this.u?.five)).child(this.usageRow("week", "7d", this.u?.week))
        .when(!!this.account || !!this.note(), el => el.child(h_flex().id("acct").w_full().pt(2).justify_center().gap(4).text_size(10).min_w(0)
          .when(!!this.account, el => el.child(div().min_w(0).truncate().text_color("#F5B27A").child(this.account)))
          .when(!!this.note(), el => el.child(div().flex_none().text_color(t.dim).child(`· ${this.note()}`)))));
    const pct = n => n == null ? "n/a" : `${Math.round(n)}%`;
    const mem = r.memTotal ? 100 * (r.memUsed ?? 0) / r.memTotal : null;
    const ram = r.memUsed != null && r.memTotal ? `${gb(r.memUsed)}/${gb(r.memTotal)} GB` : "n/a";
    const vram = r.vramUsed == null ? "" : r.vramTotal ? ` · ${gb(r.vramUsed)}/${gb(r.vramTotal)} GB` : ` · ${gb(r.vramUsed)} GB`;
    return root
      .child(this.row("cpu", "CPU", r.cpu, pct(r.cpu)))
      .child(this.row("ram", "RAM", mem, ram))
      .child(this.row("gpu", "GPU", r.gpu, r.gpu == null ? "n/a" : pct(r.gpu) + vram));
  }

}
