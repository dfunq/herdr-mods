// The peerlink spaces list's right-click menu: Herdr's space items, plus nesting the
// space under another one or moving it back to the top level. peerlink keeps the
// nesting: these ask it through the shared key peerlink.nest, and the list draws
// what peerlink's tree file says once it answers (it refuses a space it doesn't let
// herdr move, such as one with a lead). Opened as a popup with props
// { tab: "space", target: { id } }. Up/Down move, Enter runs, Esc closes.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, spaces, shared, setShared, readTextFile, home } from "herdr";

const NEST_KEY = "peerlink.nest", NEST_SHOW_MS = 6000;

// Ask peerlink to nest space `id` under `parent` (null: the top level). The same request the list makes on a drop.
function askNest(id, parent) {
  const now = Date.now();
  const kept = Object.fromEntries(Object.entries(shared(NEST_KEY) ?? {}).filter(([, r]) => now - (r?.at ?? 0) < 60000));
  setShared(NEST_KEY, { ...kept, [id]: { parent: parent ?? null, at: now } });
}

// Space id -> parent space id: peerlink's tree file, with requests it hasn't answered yet on top.
function withPending(parents) {
  const out = { ...parents }, now = Date.now();
  for (const [id, r] of Object.entries(shared(NEST_KEY) ?? {})) {
    if (now - (r?.at ?? 0) >= NEST_SHOW_MS) continue;
    if (r.parent) out[id] = r.parent;
    else delete out[id];
  }
  return out;
}

function nestedIn(id, top, parents) {
  for (let p = parents[id], seen = new Set([id]); p && !seen.has(p); p = parents[p]) {
    if (p === top) return true;
    seen.add(p);
  }
  return false;
}

export default class SpaceMenu extends View {
  init(_props, cx) {
    this.at = 0;
    this.picking = false; // showing the spaces to nest under
    this.parents = {};
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.spawn(async (cx) => {
      try {
        const got = JSON.parse((await readTextFile(`${home()}/.peerlink/herdr-tree.json`)) || "{}");
        this.parents = (got && typeof got.parents === "object" && got.parents) || {};
      } catch {}
      cx.notify();
    });
  }

  space() {
    return spaces().find((s) => s.id === props()?.target?.id);
  }

  // [label, icon, action] rows for what's shown now.
  items() {
    const me = this.space();
    if (!me) return [];
    const parents = withPending(this.parents);
    if (this.picking) {
      // Spaces on the same machine, but not this one or one nested in it (a loop).
      const under = spaces().filter((s) => s.id !== me.id && (s.machine ?? null) === (me.machine ?? null) && !nestedIn(s.id, me.id, parents));
      return [
        ["Back", "chevron-left", () => { this.picking = false; this.at = 0; return true; }],
        ...under.map((s) => [s.name || s.id, parents[me.id] === s.id ? "check" : "folder", () => askNest(me.id, s.id)]),
      ];
    }
    return [
      ["Rename", "square-pen", () => run("space.rename", { id: me.id })],
      ["Nest under…", "layers", () => { this.picking = true; this.at = 0; return true; }],
      ...(parents[me.id] ? [["Move to top level", "panel-left", () => askNest(me.id, null)]] : []),
      ["More (Herdr menu)", "terminal", () => openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: me.id } } })],
      ["Close", "x", () => run("space.close", { id: me.id })],
    ];
  }

  choose(i, cx) {
    const it = this.items()[i];
    if (!it) return;
    const stay = it[2]() === true; // Back and Nest under… change the menu instead of closing it
    if (stay) cx.notify();
    else closeOverlay(props()?.overlay);
  }

  render() {
    const t = theme();
    const list = this.items();
    return v_flex()
      .id("peerlink-space-menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .max_h(310)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .overflow_y_scrollbar()
      .on_key_down((e, cx) => {
        if (!list.length) return;
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") this.choose(this.at, cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.notify();
      })
      .children(list.map((it, i) =>
        v_flex()
          .when(!this.picking && it[1] === "x", (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
          .when(this.picking && i === 1, (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
          .child(h_flex()
            .id(`pmi-${i}`)
            .h(31)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .text_color(t.foreground)
            .when(i === this.at, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.choose(i, cx))
            .child(svg(`mods/workspace-chrome/${it[1]}.svg`).size(14).flex_none().text_color(t.muted))
            .child(div().flex_1().truncate().child(it[0])))));
  }
}
