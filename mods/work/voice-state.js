// What the voice mic and the "heard" line show, worked out from the voice state (source.js: herdr voice's, or an older
// peerlink's while that one is on) and the focused
// pane. The same file sits in mods/voice/state.js and mods/work/voice-state.js (a mod loads only its own folder; the
// work toolbar draws the mic); tests/voice.test.mjs checks the two copies match. Pure, so the tests run it under node.

// How long a result (sent, cancelled, no agent here) stays on the line after it happens, in seconds.
export const RESULT_S = 3;

export function parse(text) {
  try {
    const v = JSON.parse(text || "{}");
    return v && typeof v === "object" ? v : {};
  } catch (e) {
    return {};
  }
}

// The focused pane as the chip names it: {name, agent}. An agent is a terminal whose program reports a status.
export function focusTarget(f, panes) {
  if (!f || !f.terminal) return { name: "", agent: false };
  const p = (panes || []).find(x => x.terminal === f.terminal && (!f.pane || x.pane === f.pane)) || {};
  const name = p.name || p.title || f.terminal;
  return { name, agent: Boolean(f.agent || p.status) };
}

const secs = (x, d) => `${Number.isFinite(Number(x)) ? Number(x) : d}s`;

// The input and timings, for the chip's tooltip.
// Where Voice is set up: the work settings, or peerlink's web UI while peerlink's own voice is the one shown.
export const where = v => (v && v.source === "peerlink" ? "peerlink's web UI, Settings › Voice" : "the work settings (the gear) › Voice");

// How to be heard: with the wake word on (herdr voice's default), only what follows it is sent.
export function wakeTip(v) {
  v = v || {};
  if (v.trigger !== "wake") return "";
  return `Start with “${v.wake || "herdr"}” (or press the listen key, ctrl-shift-h): anything else the mic hears, a TV or a call, isn't sent. `;
}

export function settingsTip(v) {
  v = v || {};
  const wait = Number(v.send_delay ?? 2);
  return `${wakeTip(v)}Mic: ${v.device || v.input || "system default"} · ${wait > 0 ? `sends after ${secs(wait, 2)}` : "sends at once"} · a ${secs(v.pause, 1.2)} pause ends a sentence. Right-click for the Voice settings.`;
}

// The chip: {mode, label, icon, pulse, tip}. mode is off, install, paused, error, warn, hearing, pending, queued,
// starting or listening.
export function chip(v, focus) {
  v = v || {};
  if (!v.on) return { mode: "off", icon: "mic-off", label: "Voice off", pulse: false, tip: `Voice is off. Switch it on in ${where(v)}.` };
  if (!v.installed) return { mode: "install", icon: "mic-off", label: "Voice: install", pulse: false, tip: `Install the voice helper in ${where(v)}.` };
  if (v.paused) return { mode: "paused", icon: "mic-off", label: "Paused", pulse: false, tip: "The microphone is off. Click to listen again." };
  if (v.error && v.helper !== "running") return { mode: "error", icon: "mic-off", label: "Voice error", pulse: false, tip: v.error };
  const set = settingsTip(v);
  if (v.pending) return { mode: "pending", icon: "mic", label: `→ ${v.pending.to}`, pulse: false, tip: `Click to drop what's waiting to be sent. ${set}` };
  if (v.hearing) {
    const t = v.target || {};
    return { mode: "hearing", icon: "mic", label: t.error ? "no agent here" : `→ ${t.name || t.terminal}`, pulse: true, tip: `Hearing you. Click to pause the microphone. ${set}` };
  }
  const q = (v.queued || [])[0];
  if (q) return { mode: "queued", icon: "mic", label: `queued → ${q.to}`, pulse: false, tip: `${q.to} is waiting on a dialog (or its status is unknown): what you said goes once it can take it. Click to drop it. ${set}` };
  if (v.warning) return { mode: "warn", icon: "mic-off", label: "mic silent", pulse: false, tip: `${v.warning}. ${set}` };
  if (v.helper !== "running") return { mode: "starting", icon: "mic", label: "Starting…", pulse: false, tip: `The voice helper is ${v.helper || "starting"}.` };
  const f = focus || {};
  return { mode: "listening", icon: "mic", label: f.agent ? f.name : "no agent here", pulse: false,
           tip: (f.agent ? `Listening: what you say goes to ${f.name}. Click to pause. ` : "Listening, but the tab in focus isn't an agent: nothing is sent. Click to pause. ") + set };
}

// The line above the status bar: null when there's nothing to show, else {text, kind, id, cancels}.
// cancels: clicking the line drops what's waiting. The line never takes the keyboard: Esc belongs to the agent
// (it interrupts a turn), so cancelling is by saying "cancel", a click, or the work.voice-cancel key.
export function line(v, now) {
  v = v || {};
  if (!v.on) return null;
  const p = v.pending;
  if (p) {
    const left = Math.ceil(p.until - now);
    const when = left > 0 ? `in ${left}s` : "when you finish";
    return { id: `p${p.id}`, kind: "pending", cancels: true,
             text: `heard: “${p.text}” · sending to ${p.to} ${when} · say cancel or click to drop` };
  }
  const q = (v.queued || [])[0];
  if (q) return { id: `q${q.terminal}`, kind: "pending", cancels: true,
                  text: `queued for ${q.to} until it's free to type into: “${q.text}” · click to drop` };
  const last = v.last;
  if (last && now - (last.at || 0) < RESULT_S) {
    const id = `l${last.at}`;
    if (last.cancelled) return { id, kind: "muted", cancels: false, text: `cancelled: “${last.text}”` };
    if (last.error && !last.to) return { id, kind: "warn", cancels: false, text: `${last.error}: “${last.text}” wasn't sent` };
    if (last.ok === false) return { id, kind: "warn", cancels: false, text: `couldn't send to ${last.to}: ${last.error}` };
    return { id, kind: "ok", cancels: false, text: `sent to ${last.to}: “${last.text}”` };
  }
  if (v.warning && !v.paused) return { id: `w${v.warning}`, kind: "warn", cancels: false, text: `${v.warning}` };
  const awake = Math.ceil((Number(v.awake_until) || 0) - now);
  if (v.trigger === "wake" && awake > 0 && !v.paused)
    return { id: `a${v.awake_until}`, kind: "muted", cancels: false,
             text: `listening · ${awake}s · what you say now goes to the tab in focus without “${v.wake || "herdr"}”` };
  return null;
}
