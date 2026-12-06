// Jira through Atlassian's Teamwork Graph CLI (`twg`), signed in with the user's own login (`twg setup`),
// the way the GitHub tab uses `gh`. Only free commands (catalog tier "basic"/Free), never Rovo Credits:
//   jira workitem query | get | transitions query | transition | comment create
// Results are turned into Jira REST's shape ({ key, fields, renderedFields }) so the panel reads them as before.
import { exec, home, window } from "herdr";
// Windows? window() can be null (a pane, or before the window is up), so the home folder's form decides then.
export const onWindows = () => { try { const p = window()?.platform; if (p) return p === "windows"; } catch {} return /^[a-z]:[\\/]|\\/i.test(home() || ""); };

// Errors the panel shows its own screen for.
export const NO_TWG = "no-twg", NO_LOGIN = "no-login", TIMEOUT = "twg-timeout";
// A write gets longer than a read: giving up on one leaves it unclear whether it happened.
export const WRITE_MS = 60000;

// herdr-app starts programs with the login shell's PATH, but twg's installer puts it in a folder
// a profile may not list yet: try PATH first, then the installer's own folder.
const candidates = () => onWindows()
  ? ["twg", `${home()}\\AppData\\Local\\Programs\\twg\\bin\\twg.exe`, `${home()}\\AppData\\Local\\Programs\\twg-msi\\twg.exe`]
  : ["twg", `${home()}/.local/bin/twg`];
let bin = null;

// exec rejects both when a program can't start and when it runs past its timeout; only the first means "not there".
// A program that can't start fails at once, so a rejection near the limit is a timeout whatever its wording.
const timedOut = (e, started, timeout) => /tim(ed|e) ?out/i.test(String(e?.message || e)) || Date.now() - started >= timeout * 0.9;

// Which twg to run, found once with a harmless `--version`: the real command then runs exactly once, so a
// slow write is never repeated from another path.
async function findBin() {
  if (bin) return bin;
  for (const b of candidates()) {
    const started = Date.now();
    try { await exec(b, ["--version"], { timeout: 10000 }); return bin = b; }
    catch (e) { if (timedOut(e, started, 10000)) return bin = b; }
  }
  throw new Error(NO_TWG);
}

const AUTH = /not (logged|signed) in|no (credentials|login|auth)|log ?in required|twg (setup|login)|unauthori[sz]ed|\b401\b|expired.*(token|login|session)|re-?authenticate|consent/i;

// Runs twg once with JSON output and returns its parsed answer. Throws Error(NO_TWG) when twg can't start,
// Error(TIMEOUT) when it didn't answer in time (a write may still have happened), Error(NO_LOGIN) when it is
// signed out, else Error(<twg's message>).
export async function twg(args, timeout = 30000) {
  const b = await findBin(), started = Date.now();
  let r;
  try { r = await exec(b, ["-o", "json", "--output-summary", "none", ...args], { timeout }); }
  catch (e) {
    if (timedOut(e, started, timeout)) throw new Error(TIMEOUT);
    bin = null; // moved or removed since: look again next time
    throw new Error(NO_TWG);
  }
  let body = null;
  try { body = JSON.parse(r.stdout); } catch {}
  const err = body?.error || (body?.ok === false ? body : null);
  if (r.code !== 0 || err) {
    const msg = (typeof err === "string" ? err : err?.message || err?.code || "") || (r.stderr || r.stdout || `twg exited ${r.code}`).trim().split("\n").pop();
    // Signed out: twg answers { ok: false, error: { code: "AUTH_REQUIRED", statusCode: 401 } } and exits 77.
    if (/^AUTH_|CONSENT/.test(err?.code || "") || err?.statusCode === 401 || AUTH.test(msg) || AUTH.test(r.stderr || "")) throw new Error(NO_LOGIN);
    throw new Error(String(msg));
  }
  if (!body) throw new Error("twg sent an answer that can't be read");
  return body;
}

// ---- shape: twg rows → Jira REST issues ----
const TOP = new Set(["key", "id", "self", "url", "ari", "renderedFields", "fields", "changelog", "comments", "remoteLinks"]);
// twg puts an issue's fields at the top level (issue.summary); REST nests them (issue.fields.summary).
// `site` is the host twg answered for (its request.site), e.g. your-site.atlassian.net.
export function asIssue(raw, site) {
  if (!raw || typeof raw !== "object") return null;
  const at = site ? `https://${String(site).replace(/^https?:\/\//, "")}` : undefined;
  if (raw.fields && typeof raw.fields === "object") return { ...raw, site: at, fields: { ...raw.fields, issuetype: raw.fields.issuetype || raw.fields.issueType } };
  const fields = {};
  for (const [k, v] of Object.entries(raw)) if (!TOP.has(k)) fields[k] = v;
  fields.issuetype ||= fields.issueType;
  if (Array.isArray(raw.comments) && !fields.comment) fields.comment = { comments: raw.comments, total: raw.comments.length };
  return { key: raw.key, id: raw.id, url: raw.url, site: at, fields, renderedFields: raw.renderedFields };
}

// The site (https://x.atlassian.net) an issue lives on: twg's request.site, else its browse link
// (never `self`, which points at api.atlassian.com).
export const siteOf = issue => { if (issue?.site) return issue.site; try { return new URL(issue?.url).origin; } catch { return null; } };
const siteIn = body => body?.request?.site || null;

const list = d => Array.isArray(d) ? d : null;
const issuesOf = body => list(body?.data?.issues) || list(body?.issues) || list(body?.data?.items?.map(x => x?.data)) || list(body?.data) || [];
// Where twg puts the next page's cursor: a GraphQL pageInfo, or Jira's nextPageToken.
function nextCursor(body) {
  for (const p of [body?.data?.pageInfo, body?.pageInfo, body?.data?.page, body?.page, body?.meta, body?.data]) {
    if (!p || typeof p !== "object") continue;
    if (p.hasNextPage === false || p.isLast === true) return null;
    const c = p.endCursor || p.nextCursor || p.nextPageToken || p.after || p.cursor;
    if (c) return String(c);
  }
  return body?.nextPageToken || body?.nextCursor || null;
}

// A JQL search, up to `max` issues; `more` says Jira had more than that.
export async function search(jql, fields, max) {
  const found = [];
  let after = null, more = false;
  for (;;) {
    const page = Math.min(100, max - found.length);
    const body = await twg(["jira", "workitem", "query", "--jql", jql, "--fields", fields, "--limit", String(page), ...(after ? ["--after", after] : [])]);
    const got = issuesOf(body).map(i => asIssue(i, siteIn(body))).filter(Boolean);
    found.push(...got);
    after = nextCursor(body);
    if (!after || !got.length) break;
    if (found.length >= max) { more = true; break; }
  }
  return { issues: found.slice(0, max), more };
}

// One issue with the given fields; `full` adds its comments and HTML for the description and comments.
export async function getIssue(key, fields, full = false) {
  const body = await twg(["jira", "workitem", "get", key, "--fields", fields, ...(full ? ["--comments"] : [])]);
  const d = body?.data;
  const raw = d?.items ? d.items[0]?.data : Array.isArray(d) ? d[0] : d ?? body;
  const issue = asIssue(raw, siteIn(body));
  if (!issue?.key) throw new Error(`Jira has no ${key}`);
  if (full) {
    const f = issue.fields, rf = issue.renderedFields = { ...(issue.renderedFields || {}) };
    rf.description = rf.description ? cleanHtml(rf.description) : toHtml(f.description);
    const cs = f.comment?.comments || [];
    rf.comment = { comments: cs.map((c, i) => {
      const html = rf.comment?.comments?.[i]?.body || c.renderedBody;
      return { body: html ? cleanHtml(html) : toHtml(c.body) };
    }) };
  }
  return issue;
}

// twg gives { id, name, toName, category }; the status menu reads REST's { id, name, to: { name, statusCategory } }.
const CATEGORY = { "to do": "new", "in progress": "indeterminate", done: "done" };
export async function transitions(key) {
  const body = await twg(["jira", "workitem", "transitions", "query", "--id", key]);
  const all = list(body?.data?.transitions) || list(body?.transitions) || list(body?.data) || [];
  return all.map(t => t.to ? t : { ...t, to: { name: t.toName || t.name, statusCategory: { key: CATEGORY[String(t.category || "").toLowerCase()] } } });
}

export const transition = (key, id) => twg(["jira", "workitem", "transition", "--id", key, "--transition-id", String(id)], WRITE_MS);

export const comment = (key, text) => twg(["jira", "workitem", "comment", "create", "--issue-id", key, "--body", text, "--body-format", "plain"], WRITE_MS);

// ---- Jira text → HTML for the detail view ----
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
// Anyone who can write to a ticket writes this HTML: only plain formatting tags stay, without attributes
// (so no remote images, styles or scripts); a link keeps its address when it's a web, mail or site link.
const TAGS = new Set("p div br hr ul ol li a h1 h2 h3 h4 h5 h6 pre code blockquote table thead tbody tr th td span strong b em i s del u sub sup".split(" "));
const safeHref = u => /^(https?:\/\/|mailto:|\/(?!\/))/i.test(String(u || "").trim());
export function cleanHtml(html) {
  const s = String(html).replace(/<!--[\s\S]*?(-->|$)/g, "").replace(/<(script|style)\b[\s\S]*?(<\/\1\s*>|$)/gi, "");
  const text = t => t.replace(/</g, "&lt;").replace(/>/g, "&gt;");
  let out = "", at = 0;
  for (const m of s.matchAll(/<(\/?)([a-z][a-z0-9]*)((?:"[^"]*"|'[^']*'|[^"'<>])*)>/gi)) {
    out += text(s.slice(at, m.index)); at = m.index + m[0].length;
    const tag = m[2].toLowerCase();
    if (!TAGS.has(tag)) continue;
    const href = tag === "a" && !m[1] ? m[3].match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/i) : null;
    const url = href ? (href[1] ?? href[2] ?? href[3]).trim() : "";
    out += `<${m[1]}${tag}${url && safeHref(url) ? ` href="${text(url).replace(/"/g, "&quot;")}"` : ""}>`;
  }
  return out + text(s.slice(at));
}
export function toHtml(v) {
  if (v == null || v === "") return "";
  if (typeof v === "object") return v.type === "doc" ? adf(v) : "";
  const s = String(v);
  if (/<\/?(p|div|br|ul|ol|li|a|h\d|pre|code|table|span|strong|em)\b/i.test(s)) return cleanHtml(s);
  return s.split(/\n{2,}/).map(p => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("");
}
// Atlassian Document Format, the common nodes; anything else keeps its text.
function adf(n) {
  if (!n) return "";
  const kids = () => (n.content || []).map(adf).join("");
  switch (n.type) {
    case "doc": return kids();
    case "paragraph": return `<p>${kids()}</p>`;
    case "heading": { const h = Math.min(6, Math.max(1, Math.trunc(Number(n.attrs?.level)) || 3)); return `<h${h}>${kids()}</h${h}>`; }
    case "bulletList": return `<ul>${kids()}</ul>`;
    case "orderedList": return `<ol>${kids()}</ol>`;
    case "listItem": return `<li>${kids()}</li>`;
    case "codeBlock": return `<pre><code>${kids()}</code></pre>`;
    case "blockquote": return `<blockquote>${kids()}</blockquote>`;
    case "rule": return "<hr>";
    case "hardBreak": return "<br>";
    case "mention": return esc(n.attrs?.text || "@someone");
    case "emoji": return esc(n.attrs?.text || n.attrs?.shortName || "");
    case "inlineCard": case "blockCard": return safeHref(n.attrs?.url) ? `<a href="${esc(n.attrs.url)}">${esc(n.attrs.url)}</a>` : "";
    case "text": {
      let t = esc(n.text || "");
      for (const m of n.marks || []) {
        if (m.type === "strong") t = `<strong>${t}</strong>`;
        else if (m.type === "em") t = `<em>${t}</em>`;
        else if (m.type === "code") t = `<code>${t}</code>`;
        else if (m.type === "strike") t = `<s>${t}</s>`;
        else if (m.type === "link" && safeHref(m.attrs?.href)) t = `<a href="${esc(m.attrs.href)}">${t}</a>`;
      }
      return t;
    }
    default: return kids();
  }
}
