// Which of Jira, GitHub and Git are on: switches in herdr's Settings › Look (the herdr-work layout's options).
// Before they moved there, the work panel's own Settings saved them as shared "integrations" ({jira, github, git}).
// That choice still holds until the person picks in Look, and on a layout without the switches.
export const INTEGRATION_OPTIONS = { jira: "integration_jira", github: "integration_github", git: "integration_git" };

// options: layoutOptions(); chosen: what the person picked in Look for this layout (settings.json's
// layouts.<name>); legacy: shared "integrations". Pure, so tests can run it.
export function integrationOn(name, { options, chosen, legacy } = {}) {
  const key = INTEGRATION_OPTIONS[name], opts = options || {};
  if (key in opts && typeof chosen?.[key] === "boolean") return opts[key] !== false;
  if (typeof legacy?.[name] === "boolean") return legacy[name];
  if (key in opts) return opts[key] !== false;
  return true;
}
