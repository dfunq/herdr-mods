// What the voice chip and the "heard" line show, worked out from peerlink's ~/.peerlink/voice.json and the focused
// pane. Pure, so tests/voice.test.mjs runs it under node.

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

// The chip: {mode, label, icon, pulse, tip}. mode is off, install, paused, error, hearing, pending or listening.
export function chip(v, focus) {
  v = v || {};
  if (!v.on) return { mode: "off", icon: "mic-off", label: "Voice off", pulse: false, tip: "Voice is off. Switch it on in peerlink's web UI, Settings › Voice." };
  if (!v.installed) return { mode: "install", icon: "mic-off", label: "Voice: install", pulse: false, tip: "Install the voice helper in peerlink's web UI, Settings › Voice." };
  if (v.paused) return { mode: "paused", icon: "mic-off", label: "Paused", pulse: false, tip: "The microphone is off. Click to listen again." };
  if (v.error && v.helper !== "running") return { mode: "error", icon: "mic-off", label: "Voice error", pulse: false, tip: v.error };
  if (v.pending) return { mode: "pending", icon: "mic", label: `→ ${v.pending.to}`, pulse: false, tip: "Click to cancel what's waiting to be sent." };
  if (v.hearing) {
    const t = v.target || {};
    return { mode: "hearing", icon: "mic", label: t.error ? "no agent here" : `→ ${t.name || t.terminal}`, pulse: true, tip: "Hearing you. Click to pause the microphone." };
  }
  if (v.helper !== "running") return { mode: "starting", icon: "mic", label: "Starting…", pulse: false, tip: `The voice helper is ${v.helper || "starting"}.` };
  const f = focus || {};
  return { mode: "listening", icon: "mic", label: f.agent ? f.name : "no agent here", pulse: false,
           tip: f.agent ? `Listening: what you say goes to ${f.name}. Click to pause.` : "Listening, but the tab in focus isn't an agent: nothing is sent. Click to pause." };
}

// The line above the status bar: null when there's nothing to show, else {text, kind, wantsKeys, id}.
// wantsKeys: it holds the keyboard so Esc cancels (only while something waits to be sent).
export function line(v, now) {
  v = v || {};
  if (!v.on) return null;
  const p = v.pending;
  if (p) {
    const left = Math.max(0, Math.ceil(p.until - now));
    return { id: `p${p.id}`, kind: "pending", wantsKeys: true,
             text: `heard: “${p.text}” · sending to ${p.to} in ${left}s · Esc cancels` };
  }
  const last = v.last;
  if (last && now - (last.at || 0) < RESULT_S) {
    const id = `l${last.at}`;
    if (last.cancelled) return { id, kind: "muted", wantsKeys: false, text: `cancelled: “${last.text}”` };
    if (last.error && !last.to) return { id, kind: "warn", wantsKeys: false, text: `${last.error}: “${last.text}” wasn't sent` };
    if (last.ok === false) return { id, kind: "warn", wantsKeys: false, text: `couldn't send to ${last.to}: ${last.error}` };
    return { id, kind: "ok", wantsKeys: false, text: `sent to ${last.to}: “${last.text}”` };
  }
  return null;
}

// The line's hold on the keyboard while something waits to be sent, as a step from its state {held, released}:
// held is {id, pane, terminal} while it has the keyboard; released is the id it last gave back, never taken again
// (the 250 ms reads keep rendering the same pending line). It takes the keyboard only from a terminal, so it always
// has somewhere to give keys and focus back; with a file, a board or a form in focus it leaves the keyboard alone.
// Returns {held, released, action}: "grab", "release" (give focus back to `to`) or "none".
export function holdStep(s, l, f) {
  const held = s?.held || null, released = s?.released ?? null;
  if (l?.wantsKeys) {
    if (held) return { held: held.id === l.id ? held : { ...held, id: l.id }, released, action: "none" };
    if (released === l.id || !f?.terminal) return { held: null, released, action: "none" };
    return { held: { id: l.id, pane: f.pane || null, terminal: f.terminal }, released, action: "grab" };
  }
  if (held) return { held: null, released: held.id, action: "release", to: held };
  return { held: null, released, action: "none" };
}

// An app shortcut: cmd (the platform key) or ctrl held. Never typed into the terminal; left to the app's keymap.
export function isShortcut(e) {
  const m = e?.modifiers || {};
  return Boolean(m.platform || m.control);
}

// A key pressed while the line holds the keyboard: {action, keys?, terminal?}.
// "pass": not held, leave the event alone. "cancel": Esc drops what's waiting. "release": give focus back and let
// the event go on to the app (a cmd/ctrl shortcut). "forward": give focus back and type the key into the terminal.
export function keyStep(held, e) {
  if (!held) return { action: "pass" };
  if (e?.key === "escape" && !isShortcut(e) && !e?.modifiers?.alt && !e?.modifiers?.shift) return { action: "cancel" };
  if (isShortcut(e) || !held.terminal) return { action: "release" };
  return { action: "forward", keys: e.keystroke, terminal: held.terminal };
}
