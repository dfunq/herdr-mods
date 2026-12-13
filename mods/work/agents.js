// Who Send to agent can type into: pure, so it is tested without herdr (tests/agents.test.mjs).
//
// herdr itself knows every agent: agents() lists each terminal whose program reports a status (Claude Code, codex,
// pi...), with its space and tab. That is the whole list without peerlink. When peerlink is installed it adds two
// things: a label on the terminals it started (peerlink.agent = its id, named in ~/.peerlink/agents.json) and
// ~/.peerlink/herdr-tree.json's names for agents you started yourself. Those names win, so a default agent saved
// by name (shared jira.send.agent) keeps working either way.

const statusOf = s => typeof s === "string" ? s : (s?.state || "");

// herdr's own name for an agent: its pane's name, else its tab's, else its address.
const herdrName = a => String(a.pane_name || a.tab_name || a.address || "").trim();

// {address, name, status}, one per live agent terminal, sorted by name. Two herdr names that clash get their space
// in front ("ops / services"), so each name picks one terminal. Inputs:
//   herdrAgents: herdr's agents(); terminals: herdr's terminals() (where peerlink's labels are);
//   agentNames: {peerlink id: name}; treeNames: {terminal address: name}. Both are {} without peerlink.
export function listAgents({ herdrAgents = [], terminals = [], agentNames = {}, treeNames = {} } = {}) {
  const byAddress = new Map();
  const peerlinkName = k => {
    const id = k?.labels?.["peerlink.agent"];
    return (id && (agentNames[id] || id)) || treeNames[k?.address] || "";
  };
  for (const k of terminals) {
    if (!k?.address || k.state !== "live") continue;
    const name = peerlinkName(k);
    if (name) byAddress.set(k.address, { address: k.address, name, status: statusOf(k.status), named: true });
  }
  const herdrOnly = [];
  for (const a of herdrAgents) {
    if (!a?.address) continue;
    const known = byAddress.get(a.address);
    if (known) { known.status = known.status || statusOf(a.status); continue; }
    const name = treeNames[a.address] || herdrName(a);
    if (!name) continue;
    const row = { address: a.address, name, status: statusOf(a.status), named: Boolean(treeNames[a.address]), space: a.space_name || "" };
    byAddress.set(a.address, row);
    if (!row.named) herdrOnly.push(row);
  }
  const rows = [...byAddress.values()];
  const counts = new Map();
  for (const r of rows) counts.set(r.name.toLowerCase(), (counts.get(r.name.toLowerCase()) || 0) + 1);
  for (const r of herdrOnly) if (r.space && counts.get(r.name.toLowerCase()) > 1) r.name = `${r.space} / ${r.name}`;
  return rows.map(({ address, name, status }) => ({ address, name, status })).sort((x, y) => x.name.localeCompare(y.name));
}

// peerlink's name files, read into what listAgents takes. A missing or broken file is {}: no peerlink.
export function parseAgentNames(text) {
  try {
    const d = JSON.parse(text || "{}");
    return Object.fromEntries((d.agents || []).filter(a => a?.id && a?.name).map(a => [a.id, a.name]));
  } catch { return {}; }
}
export function parseTreeNames(text) {
  try {
    const t = JSON.parse(text || "{}");
    return t && typeof t.names === "object" && t.names && !Array.isArray(t.names) ? t.names : {};
  } catch { return {}; }
}
