// Terminal | Board: a two-button switch at the left of the header bar, before the tabs. (Where the system draws
// no window buttons, as on Windows, the tab bar ends with minimize, maximize and close, so they stay at the far
// right.) It flips the layout's "view" stack between the shown tab's terminals ("main") and the work mod's
// full-size Jira board ("board"). Choosing a tab, space or agent elsewhere brings the
// terminals back, so the board never hides the terminal you just asked for.
// In this layout the git panel opens from the work panel's toolbar, so this mod also turns off
// the tab bar's own Changes button (shared "workspace.panels"), which would open nothing.
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { layout, run, theme, focused, checking, shared, setShared } from "herdr";

const STACK = "view";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

const show = child => run("layout.select", { stack: STACK, child });

export default class ViewSwitch extends View {
  init() { this.where = null; }

  render() {
    const t = theme(), root = layout(), stack = find(root, STACK);
    if (!stack) return div();
    // Files stays in the tab bar; the git panel opens from the work toolbar.
    const panels = shared("workspace.panels") ?? ["files", "changes"];
    if (panels.includes("changes") && !checking()) setShared("workspace.panels", panels.filter(p => p !== "changes"));
    const active = stack.active ?? stack.children?.[0]?.id ?? "main";

    // A different tab, space or agent was picked (tab strip, sidebar, agent list, a key)
    // while the board shows: go back to the terminals. The focused terminal counts too, so
    // clicking another agent in the same tab brings its terminal up.
    const f = focused(), where = f ? `${f.space}/${f.tab}/${f.terminal ?? ""}/${f.agent ?? ""}` : null;
    if (this.where !== null && where !== this.where && active !== "main" && !checking()) show("main");
    this.where = where;

    const seg = (id, icon, label, on) => h_flex().id(`view-${id}`).h_full().px(9).gap(6).items_center()
      .text_size(12).text_color(on ? t.foreground : t.muted)
      .when(on, el => el.bg(t.selected))
      .hover(s => s.bg(on ? t.selected : t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => { if (!on) show(id); })
      .child(svg(`mods/view-switch/icons/${icon}.svg`).w(14).h(14).flex_none().text_color(on ? t.accent : t.muted))
      .child(label);

    return h_flex().id("view-switch").size_full().pl(10).pr(6).items_center().justify_start().bg(t.chrome).border_b(1).border_color(t.border)
      .child(h_flex().h(26).rounded(6).border(1).border_color(t.border).overflow_hidden()
        .child(seg("main", "terminal", "Terminal", active === "main"))
        .child(div().w(1).h_full().bg(t.border))
        .child(seg("board", "board", "Board", active === "board")));
  }
}
