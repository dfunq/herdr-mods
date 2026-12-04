// Jira through Atlassian's Teamwork Graph CLI (`twg`), signed in with the user's own login (`twg setup`),
// the way the GitHub tab uses `gh`. Only free commands (catalog tier "basic"/Free), never Rovo Credits:
//   jira workitem query | get | transitions query | transition | comment create
// Results are turned into Jira REST's shape ({ key, fields, renderedFields }) so the panel reads them as before.
import { exec, home, window } from "herdr";

// Errors the panel shows its own screen for.
export const NO_TWG = "no-twg", NO_LOGIN = "no-login";

// herdr-app starts programs with the login shell's PATH, but twg's installer puts it in a folder
// a profile may not list yet: try PATH first, then the installer's own folder.
const candidates = () => window().platform === "windows"
  ? ["twg", `${home()}\\AppData\\Local\\Programs\\twg\\bin\\twg.exe`]
  : ["twg", `${home()}/.local/bin/twg`];
let bin = null;

const AUTH = /not (logged|signed) in|no (credentials|login|auth)|log ?in required|twg (setup|login)|unauthori[sz]ed|\b401\b|expired.*(token|login|session)|re-?authenticate|consent/i;

// Runs twg with JSON output and returns its parsed answer. Throws Error(NO_TWG) when twg can't start,
// Error(NO_LOGIN) when it is signed out, else Error(<twg's message>).
export async function twg(args, timeout = 30000) {
  const full = ["-o", "json", "--output-summary", "none", ...args];
  let r = null;
  for (const b of bin ? [bin] : candidates()) {
    try { r = await exec(b, full, { timeout }); bin = b; break; } catch {}
  }
  if (!r) throw new Error(NO_TWG);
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
    rf.description ||= toHtml(f.description);
    const cs = f.comment?.comments || [];
    rf.comment = { comments: cs.map((c, i) => ({ body: rf.comment?.comments?.[i]?.body || c.renderedBody || toHtml(c.body) })) };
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

export const transition = (key, id) => twg(["jira", "workitem", "transition", "--id", key, "--transition-id", String(id)]);

export const comment = (key, text) => twg(["jira", "workitem", "comment", "create", "--issue-id", key, "--body", text, "--body-format", "plain"]);

// ---- Jira text → HTML for the detail view ----
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
export function toHtml(v) {
  if (v == null || v === "") return "";
  if (typeof v === "object") return v.type === "doc" ? adf(v) : "";
  const s = String(v);
  if (/<\/?(p|div|br|ul|ol|li|a|h\d|pre|code|table|span|strong|em)\b/i.test(s)) return s;
  return s.split(/\n{2,}/).map(p => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("");
}
// Atlassian Document Format, the common nodes; anything else keeps its text.
function adf(n) {
  if (!n) return "";
  const kids = () => (n.content || []).map(adf).join("");
  switch (n.type) {
    case "doc": return kids();
    case "paragraph": return `<p>${kids()}</p>`;
    case "heading": return `<h${n.attrs?.level || 3}>${kids()}</h${n.attrs?.level || 3}>`;
    case "bulletList": return `<ul>${kids()}</ul>`;
    case "orderedList": return `<ol>${kids()}</ol>`;
    case "listItem": return `<li>${kids()}</li>`;
    case "codeBlock": return `<pre><code>${kids()}</code></pre>`;
    case "blockquote": return `<blockquote>${kids()}</blockquote>`;
    case "rule": return "<hr>";
    case "hardBreak": return "<br>";
    case "mention": return esc(n.attrs?.text || "@someone");
    case "emoji": return esc(n.attrs?.text || n.attrs?.shortName || "");
    case "inlineCard": case "blockCard": return n.attrs?.url ? `<a href="${esc(n.attrs.url)}">${esc(n.attrs.url)}</a>` : "";
    case "text": {
      let t = esc(n.text || "");
      for (const m of n.marks || []) {
        if (m.type === "strong") t = `<strong>${t}</strong>`;
        else if (m.type === "em") t = `<em>${t}</em>`;
        else if (m.type === "code") t = `<code>${t}</code>`;
        else if (m.type === "strike") t = `<s>${t}</s>`;
        else if (m.type === "link" && m.attrs?.href) t = `<a href="${esc(m.attrs.href)}">${t}</a>`;
      }
      return t;
    }
    default: return kids();
  }
}
