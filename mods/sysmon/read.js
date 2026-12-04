// What each platform runs per tick, and how its output turns into numbers.
// Pure functions (no herdr imports), so they can be tried with plain node.
// A reading is { cpu, memUsed, memTotal, gpu, vramUsed, vramTotal }: percentages 0..100,
// sizes in bytes, null for anything that didn't answer.

const num = s => { const t = String(s ?? "").trim(); if (!t) return null; const n = Number(t.replace(",", ".")); return Number.isFinite(n) ? n : null; };
const clamp = n => n == null ? null : Math.max(0, Math.min(100, n));

// macOS: iostat's second sample is the last second's CPU (the first is since boot), vm_stat and
// hw.memsize give memory, IOAccelerator's PerformanceStatistics gives GPU use without sudo.
export const MAC_SCRIPT = [
  "iostat -n 0 -c 2 -w 1 | tail -1",
  "echo ---; sysctl -n hw.memsize; vm_stat",
  "echo ---; ioreg -r -d 1 -c IOAccelerator | grep -o '\"PerformanceStatistics\" = {[^}]*}'",
].join("; ");

export function parseMac(out) {
  const [cpuPart = "", memPart = "", gpuPart = ""] = out.split(/^---$/m);
  const r = blank();
  // "  5  2 92  2.19 2.47 2.47": us sy id, then load averages.
  const c = cpuPart.trim().split(/\s+/).map(Number);
  if (c.length >= 3 && c.slice(0, 3).every(Number.isFinite)) r.cpu = clamp(100 - c[2]);
  const lines = memPart.trim().split("\n");
  r.memTotal = num(lines[0]);
  const page = num(memPart.match(/page size of (\d+) bytes/)?.[1]) ?? 4096;
  const pages = name => num(memPart.match(new RegExp(`^${name}:\\s+(\\d+)`, "m"))?.[1]);
  // Activity Monitor's "Memory Used": app memory (anonymous minus purgeable) + wired + compressed.
  const anon = pages("Anonymous pages"), wired = pages("Pages wired down"), comp = pages("Pages occupied by compressor");
  if (anon != null && wired != null) r.memUsed = (anon - (pages("Pages purgeable") ?? 0) + wired + (comp ?? 0)) * page;
  // Several accelerators (an eGPU, a second card): report the busiest.
  for (const m of gpuPart.matchAll(/"Device Utilization %"=(\d+)/g)) r.gpu = Math.max(r.gpu ?? 0, clamp(num(m[1])));
  const used = [...gpuPart.matchAll(/"In use system memory"=(\d+)/g)].map(m => num(m[1]));
  if (used.length) r.vramUsed = Math.max(...used);
  const vram = [...gpuPart.matchAll(/"vramUsedBytes"=(\d+)/g)].map(m => num(m[1]));
  if (vram.length) r.vramUsed = Math.max(...vram);
  return r;
}

// Linux: /proc/stat's totals (CPU is the change since the last tick), /proc/meminfo,
// then nvidia-smi or an AMD/Intel card's gpu_busy_percent from sysfs.
export const LINUX_SCRIPT = [
  "head -1 /proc/stat",
  "grep -E '^(MemTotal|MemAvailable):' /proc/meminfo",
  "echo ---",
  "nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits 2>/dev/null"
    + " || for d in /sys/class/drm/card*/device; do [ -r $d/gpu_busy_percent ] && echo amd $(cat $d/gpu_busy_percent)"
    + " $(cat $d/mem_info_vram_used 2>/dev/null) $(cat $d/mem_info_vram_total 2>/dev/null) && break; done",
  "true",
].join("; ");

// prev is the last tick's { busy, total } CPU counters, or null; returns { reading, cpuTicks }.
export function parseLinux(out, prev) {
  const [sys = "", gpuPart = ""] = out.split(/^---$/m);
  const r = blank();
  let cpuTicks = null;
  const stat = sys.match(/^cpu\s+(.+)$/m);
  if (stat) {
    const v = stat[1].trim().split(/\s+/).map(Number);
    const idle = (v[3] || 0) + (v[4] || 0), total = v.slice(0, 8).reduce((a, b) => a + (b || 0), 0);
    cpuTicks = { busy: total - idle, total };
    if (prev && total > prev.total) r.cpu = clamp(100 * (cpuTicks.busy - prev.busy) / (total - prev.total));
  }
  const kb = name => num(sys.match(new RegExp(`^${name}:\\s+(\\d+)`, "m"))?.[1]);
  const total = kb("MemTotal"), avail = kb("MemAvailable");
  if (total != null) r.memTotal = total * 1024;
  if (total != null && avail != null) r.memUsed = (total - avail) * 1024;
  const g = gpuPart.trim().split("\n")[0] || "";
  if (g.startsWith("amd ")) {
    const [, busy, used, all] = g.split(/\s+/);
    r.gpu = clamp(num(busy)); r.vramUsed = num(used); r.vramTotal = num(all);
  } else Object.assign(r, parseNvidia(gpuPart));
  return { reading: r, cpuTicks };
}

// nvidia-smi's CSV, one line per card (MiB): show the busiest card and add up the memory.
export function parseNvidia(out) {
  const rows = String(out || "").trim().split(/\r?\n/).map(l => l.split(",").map(num)).filter(c => c.length >= 3 && c[0] != null);
  if (!rows.length) return {};
  return {
    gpu: clamp(Math.max(...rows.map(c => c[0]))),
    vramUsed: rows.reduce((a, c) => a + (c[1] ?? 0), 0) * 1048576,
    vramTotal: rows.reduce((a, c) => a + (c[2] ?? 0), 0) * 1048576,
  };
}

// Windows: typeperf samples CPU over a second and reads free memory without starting PowerShell.
// Counter names are the English ones; a Windows in another language shows n/a for CPU and RAM.
export const WIN_COUNTERS = ["\\Processor(_Total)\\% Processor Time", "\\Memory\\Available MBytes"];
export const NVIDIA_ARGS = ["--query-gpu=utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"];

// The last CSV row: "time","cpu","available MB".
export function parseTypeperf(out, memTotal) {
  const r = blank();
  const row = String(out || "").split(/\r?\n/).filter(l => /^"\d/.test(l)).pop();
  if (!row) return r;
  const f = row.split('","').map(s => s.replace(/"/g, ""));
  r.cpu = clamp(num(f[1]));
  const availMb = num(f[2]);
  r.memTotal = memTotal;
  if (memTotal && availMb != null) r.memUsed = Math.max(0, memTotal - availMb * 1048576);
  return r;
}

export function blank() {
  return { cpu: null, memUsed: null, memTotal: null, gpu: null, vramUsed: null, vramTotal: null };
}

// 17179869184 -> "16"; 1288490188 -> "1.2". Gigabytes, one decimal below 10.
export function gb(bytes) {
  if (bytes == null) return "?";
  const g = bytes / 1073741824;
  return g >= 10 ? g.toFixed(0) : g.toFixed(1);
}
