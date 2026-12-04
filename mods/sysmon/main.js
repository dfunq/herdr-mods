// System monitor: this computer's CPU %, memory used/total and GPU % (with GPU memory where the
// platform reports it). One reader process every 2 seconds, none while the window is hidden.
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, theme, checking, window } from "herdr";
import { MAC_SCRIPT, parseMac, LINUX_SCRIPT, parseLinux, WIN_COUNTERS, NVIDIA_ARGS, parseTypeperf, parseNvidia, blank, gb } from "./read.js";

const TICK = 2000;

export default class SysMon extends View {
  init(_props, cx) {
    this.r = blank();
    this.busy = false;
    this.n = 0;
    this.cpuTicks = null;
    this.winMem = null;
    if (checking()) return;
    cx.timer.every(TICK, (cx) => this.tick(cx));
    this.tick(cx);
  }

  tick(cx) {
    // Hidden, minimized or covered: skip the read; the next tick after it shows again resumes.
    if (this.busy || window()?.visible === false) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try { await this.read(); } catch {} finally { this.busy = false; }
      cx.notify();
    });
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
    return h_flex().id(id).gap(8).items_center().h(16)
      .child(div().w(30).flex_none().text_color(t.dim).child(label))
      .child(div().flex_1().h(4).rounded(2).bg(t.raised)
        .when(fill != null, el => el.child(div().h_full().w(`${Math.max(2, Math.round(pct))}%`).rounded(2).bg(fill))))
      .child(div().w(84).flex_none().text_right().text_color(pct == null ? t.dim : t.muted).truncate().child(value));
  }

  render() {
    const t = theme(), r = this.r;
    const pct = n => n == null ? "n/a" : `${Math.round(n)}%`;
    const mem = r.memTotal ? 100 * (r.memUsed ?? 0) / r.memTotal : null;
    const ram = r.memUsed != null && r.memTotal ? `${gb(r.memUsed)}/${gb(r.memTotal)} GB` : "n/a";
    const vram = r.vramUsed == null ? "" : r.vramTotal ? ` · ${gb(r.vramUsed)}/${gb(r.vramTotal)} GB` : ` · ${gb(r.vramUsed)} GB`;
    return v_flex().id("root").size_full().justify_center().px(16).gap(4).text_size(11).text_color(t.foreground)
      .child(this.row("cpu", "CPU", r.cpu, pct(r.cpu)))
      .child(this.row("ram", "RAM", mem, ram))
      .child(this.row("gpu", "GPU", r.gpu, r.gpu == null ? "n/a" : pct(r.gpu) + vram));
  }
}
