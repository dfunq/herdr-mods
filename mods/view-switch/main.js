// Terminal | Board: a two-button switch at the right of the header bar. It flips the
// layout's "view" stack between the shown tab's terminals ("main") and the work mod's
// full-size Jira board ("board"). Choosing a tab, space or agent elsewhere brings the
// terminals back, so the board never hides the terminal you just asked for.
// A third segment, Changes, opens or closes the right panel on the git mod. It stands in for
// the tab bar's own Changes button, which this mod turns off (shared "workspace.panels").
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
    // Files stays in the tab bar; Changes lives here.
    const panels = shared("workspace.panels") ?? ["files", "changes"];
    if (panels.includes("changes") && !checking()) setShared("workspace.panels", panels.filter(p => p !== "changes"));
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const changesOn = !!panel && !panel.hidden && body?.active === "changes";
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
      .on_click(() => {
        if (id === "changes") {
          if (on) run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: "changes" }); run("layout.show", { id: "panel" }); }
        } else if (!on) show(id);
      })
      .child(svg(`mods/view-switch/icons/${icon}.svg`).w(14).h(14).flex_none().text_color(on ? t.accent : t.muted))
      .child(label);

    return h_flex().id("view-switch").size_full().pl(6).pr(10).items_center().justify_end().bg(t.chrome).border_b(1).border_color(t.border)
      .child(h_flex().h(26).rounded(6).border(1).border_color(t.border).overflow_hidden()
        .child(seg("main", "terminal", "Terminal", active === "main"))
        .child(div().w(1).h_full().bg(t.border))
        .child(seg("board", "board", "Board", active === "board"))
        .child(div().w(1).h_full().bg(t.border))
        .child(seg("changes", "changes", "Changes", changesOn)));
  }
}
