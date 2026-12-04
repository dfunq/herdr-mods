// peerlink beside herdr's own spaces and agents lists: leads, what waits on you (approvals first), open tasks, and
// "New agent…", "Set lead…" and "Link…". Acting as you needs a pairing: the panel shows a code, you approve on
// Touch ID or in your chat only if the prompt shows the same code, and the token stays in memory (client.js).
// The same file draws the three forms, opened as popups with props {form: "new" | "lead" | "link"}.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { theme, props, spaces, hc, home, readTextFile, pickFolder, openOverlay, closeOverlay, notify, shared, checking } from "herdr";
import * as client from "./client.js";

const ctx = () => ({ fetch, base: shared("peerlink.url") || client.BASE });
const sleeper = (cx) => (ms) => new Promise((ok) => cx.timer.after(ms, () => ok()));
const ago = (s) => {
  const m = Math.max(0, Math.round((Date.now() / 1000 - s) / 60));
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};
const tabId = () => "tb" + Array.from({ length: 32 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("");

function button(t, id, text, action, { primary = false, small = false, off = false } = {}) {
  return h_flex().id(id).h(small ? 22 : 28).px(small ? 8 : 12).items_center().rounded(7)
    .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
    .text_color(primary ? t.solid_foreground : t.foreground).text_size(small ? 11 : 12).font_medium()
    .when(!off, (e) => e.cursor_pointer().hover((s) => s.opacity(0.88)).on_click(action))
    .when(off, (e) => e.opacity(0.45))
    .child(text);
}

const heading = (t, text, n) => h_flex().pt(12).pb(4).gap(6).items_center()
  .child(div().text_size(11).font_semibold().text_color(t.dim).child(text.toUpperCase()))
  .when(n !== undefined, (e) => e.child(div().text_size(11).text_color(t.dim).child(String(n))));

export default class Peerlink extends View {
  init(p, cx) {
    this.form = p?.form || "";
    this.snap = null;
    this.busy = "";
    this.note = "";
    if (checking()) return;
    if (this.form) return this.initForm(cx);
    cx.timer.every(3000, (cx) => this.refresh(cx));
    cx.timer.every(1500, (cx) => this.pollPairing(cx));
    this.refresh(cx);
  }

  // The panel.

  refresh(cx) {
    if (!client.status().paired) return;
    cx.spawn(async (cx) => {
      const r = await client.call(ctx(), "GET", "/api/snapshot");
      if (r.code === 200) this.snap = client.view(r.body);
      else if (r.code !== 401) this.note = r.body.error || "";
      cx.notify();
    });
  }

  pollPairing(cx) {
    if (!client.status().pairing) return;
    cx.spawn(async (cx) => {
      const s = await client.pollPairing(ctx());
      if (s.paired) this.refresh(cx);
      cx.notify();
    });
  }

  pair(cx) {
    cx.spawn(async (cx) => { await client.startPairing(ctx()); cx.notify(); });
  }

  act(cx, label, method, path, body) {
    this.busy = label;
    cx.notify();
    cx.spawn(async (cx) => {
      const confirm = (what) => {
        this.busy = `Confirm on Touch ID or in chat: ${what}`;
        cx.notify();
        return client.stepUp(ctx(), what, { sleep: sleeper(cx) });
      };
      const r = await client.call(ctx(), method, path, body, { confirm });
      this.busy = "";
      this.note = r.code >= 200 && r.code < 300 ? "" : r.body.error || `failed (${r.code})`;
      this.refresh(cx);
      cx.notify();
    });
  }

  render(cx) {
    if (this.form) return this.renderForm(cx);
    const t = theme();
    const s = client.status();
    const root = v_flex().id("peerlink").size_full().bg(t.surface).text_color(t.foreground).text_size(12.5).px(12).py(10).overflow_y_scroll();
    const top = h_flex().gap(6).items_center()
      .child(div().flex_1().text_size(13).font_semibold().child("peerlink"))
      .child(div().text_size(11).text_color(s.paired ? t.success ?? t.accent : t.dim).child(s.paired ? "paired" : s.pairing ? "pairing…" : "not paired"));
    root.child(top);
    const actions = h_flex().pt(8).gap(6).flex_wrap()
      .child(button(t, "pl-new", "New agent…", () => this.openForm("new")))
      .child(button(t, "pl-lead", "Set lead…", () => this.openForm("lead"), { off: !s.paired }))
      .child(button(t, "pl-link", "Link…", () => this.openForm("link"), { off: !s.paired }));
    root.child(actions);

    if (s.pairing) {
      root.child(v_flex().mt(14).p(12).gap(6).rounded(10).border_1().border_color(t.accent).bg(t.background)
        .child(div().text_size(11.5).text_color(t.dim).child("Pairing code"))
        .child(div().text_size(30).font_semibold().child(s.code))
        .child(div().text_size(11.5).text_color(t.muted).child("Approve on Touch ID or in your chat only if the prompt shows this same code."))
        .child(h_flex().pt(4).child(button(t, "pl-cancel", "Cancel", (_e, cx) => { client.forget(""); cx.notify(); }, { small: true }))));
      return root;
    }
    if (!s.paired) {
      root.child(v_flex().mt(14).gap(8)
        .child(div().text_size(12).text_color(t.muted).child("Pair to see leads, approvals and tasks here and act on them as you. You approve on Touch ID or in your chat; the pairing lasts until herdr-app quits or peerlink restarts."))
        .when(Boolean(s.error), (e) => e.child(div().text_size(11.5).text_color(t.warning ?? t.accent).child(s.error)))
        .child(h_flex().child(button(t, "pl-pair", "Pair with peerlink", (_e, cx) => this.pair(cx), { primary: true }))));
      return root;
    }

    const v = this.snap;
    if (this.busy) root.child(div().pt(8).text_size(11.5).text_color(t.accent).child(this.busy));
    if (this.note) root.child(div().pt(8).text_size(11.5).text_color(t.warning ?? t.accent).child(this.note));
    if (!v) return root.child(div().pt(12).text_color(t.dim).child("Loading…"));

    root.child(heading(t, "Approvals", v.approvals.length));
    if (!v.approvals.length) root.child(div().text_color(t.dim).text_size(11.5).child("Nothing waits for your yes."));
    for (const a of v.approvals) {
      root.child(v_flex().py(4).gap(3)
        .child(div().child(`${a.who}: ${a.title || a.text || a.id}`))
        .child(h_flex().gap(6).items_center()
          .child(div().flex_1().text_size(11).text_color(t.dim).child(`${a.id} · ${ago(a.since)}`))
          .child(button(t, `pl-ok-${a.id}`, "Approve", (_e, cx) => this.act(cx, `Approving ${a.id}…`, "POST", "/api/inbox", { kind: "approval", id: a.id, action: "approve" }), { small: true, primary: true }))
          .child(button(t, `pl-no-${a.id}`, "Deny", (_e, cx) => this.act(cx, `Denying ${a.id}…`, "POST", "/api/inbox", { kind: "approval", id: a.id, action: "deny" }), { small: true }))));
    }

    root.child(heading(t, "Inbox", v.inbox.length));
    for (const i of v.inbox.slice(0, 12)) {
      root.child(h_flex().py(2).gap(6)
        .child(div().text_size(11).text_color(t.dim).w(58).child(i.kind))
        .child(div().flex_1().truncate().child(`${i.who}: ${i.title || i.id}`)));
    }

    root.child(heading(t, "Leads", v.leads.length));
    for (const l of v.leads) {
      root.child(h_flex().py(2).gap(6).items_center()
        .child(div().w(7).h(7).rounded(4).bg(l.live ? t.success ?? t.accent : t.dim))
        .child(div().flex_1().truncate().child(l.space))
        .child(div().text_color(t.muted).child(l.name)));
    }

    root.child(heading(t, "Tasks", v.tasks.length));
    for (const k of v.tasks.slice(0, 20)) {
      root.child(v_flex().py(2)
        .child(div().truncate().child(k.title || k.text || k.id))
        .child(div().text_size(11).text_color(t.dim).child(`${k.id} · ${k.owner || "?"} · ${k.status.replace("_", " ")}`)));
    }

    root.child(h_flex().pt(14).gap(6).items_center()
      .child(div().flex_1().text_size(11).text_color(t.dim).child(v.version ? `peerlink ${v.version}` : ""))
      .child(button(t, "pl-unpair", "Unpair", (_e, cx) => cx.spawn(async (cx) => { await client.unpair(ctx()); this.snap = null; cx.notify(); }), { small: true })));
    return root;
  }

  openForm(form) {
    openOverlay({ mod: "peerlink", kind: "dialog", width: 380, height: form === "new" ? 300 : 420, props: { form } });
  }

  // The forms.

  initForm(cx) {
    this.input = InputState.new({ placeholder: this.form === "link" ? "names, comma separated" : "name" });
    this.input.on("change", (_e, cx) => cx.notify());
    this.input.on("submit", (_e, cx) => this.submit(cx));
    this.input.focus();
    this.handle = cx.focus_handle();
    const active = spaces().find((s) => s.active);
    this.space = active?.id ?? "";
    this.folder = active?.folder || "";
    this.pick = "";  // an agent id (lead, link) or a peerlink space (lead)
    this.pspace = "";
    if (this.form !== "new") {
      cx.spawn(async (cx) => {
        const r = await client.call(ctx(), "GET", "/api/snapshot");
        if (r.code === 200) this.snap = client.view(r.body);
        else this.note = r.body.error || "not paired";
        cx.notify();
      });
    }
  }

  close() { closeOverlay(props().overlay); }

  submit(cx) {
    const text = this.input.value().trim();
    cx.spawn(async (cx) => {
      let r;
      if (this.form === "new") {
        if (!/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(text)) { this.note = "a name: letters, digits, - and _"; return cx.notify(); }
        const def = await readTextFile(`${home()}/.claude/agents/${text}.md`);
        const space = spaces().find((s) => s.id === this.space);
        const args = ["run", "--bg", "--json", "--no-parent", "--outlive-parent", "--cwd", this.folder || home(), "--name", text,
          "--label", "peerlink=1", "--label", `peerlink.agent=${text}`,
          ...(space ? ["--label", `herdr.space=${space.id}`, "--label", `herdr.tab=${tabId()}`] : []),
          ...(space?.machine ? ["--on", space.machine] : []),
          "--", "claude", ...(def !== null ? ["--agent", text] : [])];
        const out = await hc(args).catch((e) => ({ code: 1, stderr: String(e) }));
        if (out.code !== 0) { this.note = (out.stderr || out.stdout || "hc run failed").trim().slice(0, 200); return cx.notify(); }
        notify({ title: `Started ${text}`, body: def !== null ? `as ~/.claude/agents/${text}.md` : "a plain Claude session", level: "info" });
        return this.close();
      }
      if (this.form === "lead") {
        const agent = this.snap?.peers.find((p) => p.id === this.pick);
        if (!agent) { this.note = "pick the agent to lead"; return cx.notify(); }
        const space = this.pspace || agent.space;
        r = await client.call(ctx(), "POST", `/api/spaces/${encodeURIComponent(space)}/lead`, { cwd: agent.cwd, id: agent.id });
      } else {
        if (!this.pick) { this.note = "pick the agent to link"; return cx.notify(); }
        const names = text.split(",").map((n) => n.trim()).filter(Boolean);
        r = await client.call(ctx(), "POST", "/api/links", { id: this.pick, names });
      }
      if (r.code === 200) return this.close();
      this.note = r.body.error || `failed (${r.code})`;
      cx.notify();
    });
  }

  renderForm(cx) {
    const t = theme();
    const title = { new: "New agent", lead: "Set lead", link: "Link agents" }[this.form];
    const row = (id, on, text, sub, pick) => h_flex().id(id).px(8).py(4).gap(6).rounded(6).cursor_pointer()
      .bg(on ? t.raised : t.popover).hover((s) => s.bg(t.raised)).on_click((_e, cx) => { pick(); cx.notify(); })
      .child(div().w(10).text_color(t.accent).child(on ? "●" : "○"))
      .child(div().flex_1().truncate().child(text))
      .child(div().text_size(11).text_color(t.dim).child(sub || ""));
    const body = v_flex().id("pl-form").track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape") { this.close(); cx.stop_propagation(); } })
      .size_full().p(16).gap(8).bg(t.popover).text_color(t.foreground).text_size(12.5)
      .child(h_flex().child(div().flex_1().text_size(15).font_semibold().child(title)).child(div().text_size(11).text_color(t.dim).child("Esc")));

    if (this.form === "new") {
      const space = spaces().find((s) => s.id === this.space);
      body.child(div().text_size(11.5).text_color(t.dim).child("Name (an agent definition in ~/.claude/agents/<name>.md is used when there is one)"))
        .child(Input.new(this.input).h(32).px(10).rounded(8).border_1().border_color(t.input).bg(t.background))
        .child(h_flex().gap(6).items_center()
          .child(div().flex_1().truncate().text_color(t.muted).child(this.folder || "~"))
          .child(button(t, "pl-folder", "Folder…", (_e, cx) => cx.spawn(async (cx) => { const f = await pickFolder({ prompt: "Use" }); if (f) this.folder = f; cx.notify(); }), { small: true })))
        .child(div().text_size(11.5).text_color(t.dim).child(`Opens as a new tab in ${space ? space.name : "the current space"}, marked as a peerlink agent.`));
    } else {
      const peers = this.snap?.peers ?? [];
      if (!this.snap) body.child(div().text_color(t.dim).child(this.note || "Loading…"));
      body.child(div().text_size(11.5).text_color(t.dim).child(this.form === "lead" ? "The agent to lead its space" : "The agent to link"));
      const list = v_flex().max_h(170).overflow_y_scroll();
      for (const p of peers) list.child(row(`pl-a-${p.id}`, this.pick === p.id, p.name, p.space, () => { this.pick = p.id; }));
      body.child(list);
      if (this.form === "link") {
        body.child(div().text_size(11.5).text_color(t.dim).child("Linked with (empty clears its links)"))
          .child(Input.new(this.input).h(32).px(10).rounded(8).border_1().border_color(t.input).bg(t.background));
      } else {
        const names = [...new Set([...(this.snap?.leads ?? []).map((l) => l.space), ...peers.map((p) => p.space).filter(Boolean)])].sort();
        body.child(div().text_size(11.5).text_color(t.dim).child("Of the space (default: the agent's own)"));
        const sp = h_flex().flex_wrap().gap(4);
        for (const n of names) sp.child(button(t, `pl-s-${n}`, n, (_e, cx) => { this.pspace = this.pspace === n ? "" : n; cx.notify(); }, { small: true, primary: this.pspace === n }));
        body.child(sp);
      }
    }
    if (this.note) body.child(div().text_size(11.5).text_color(t.warning ?? t.accent).child(this.note));
    body.child(h_flex().pt(6).gap(8).justify_end()
      .child(button(t, "pl-cancel", "Cancel", () => this.close()))
      .child(button(t, "pl-go", this.form === "new" ? "Start" : "Save", (_e, cx) => this.submit(cx), { primary: true })));
    return body;
  }
}
