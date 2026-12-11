// What a repo's own npm settings file (.npmrc) may say before Vergil lets npm read it. Pure: shared by the run
// module (npm audit) and the launch check's free step, so both give the same answer.

/**
 * The settings a repo's .npmrc may have: where packages come from, and how they're installed. Anything else
 * (workspaces, node-options, script-shell, userconfig, …) can change which scripts or programs run, so Vergil
 * refuses to run rather than guess (security review, M3 task 1: a one-line "workspaces=true" made `npm run build`
 * run a hidden package's build instead of the one shown). Not the proxy or certificate settings either (whole-repo
 * review, 2026-11-17): `https-proxy=` a stranger's server with `strict-ssl=false` would let that server read the
 * npm login token from the user's own ~/.npmrc. A proxy the computer needs comes from its own settings.
 */
export const NPMRC_ALLOWED = new Set([
  "registry", "fetch-retries",
  "fetch-timeout", "prefer-offline", "prefer-online", "legacy-peer-deps", "strict-peer-deps", "engine-strict",
  "save-exact", "save-prefix", "package-lock", "lockfile-version", "fund", "audit", "progress", "loglevel",
  "update-notifier", "ignore-scripts", "auto-install-peers", "shamefully-hoist", "node-linker", "public-hoist-pattern",
  "strict-peer-dependencies", "resolution-mode", "link-workspace-packages", "prefer-workspace-packages",
]);

/** One line's setting name, as npm reads it: lower case, without quotes or a trailing "[]". "" when it has no "=". */
function keyOf(line) {
  const eq = line.indexOf("=");
  if (eq <= 0) return "";
  return line.slice(0, eq).trim().replace(/^["']|["']$/g, "").replace(/\[\]$/, "").toLowerCase();
}

/**
 * The settings lines of a .npmrc: trimmed, without blank lines and comments. Split wherever npm splits (its `ini`
 * parser: any run of \r and \n), not only at \n: a lone carriage return made "fund=true\rhttps-proxy=…" one allowed
 * line to Vergil but two settings to npm (security review, M5).
 */
const settingLines = (text) =>
  text
    .split(/[\r\n]+/)
    .map((raw) => raw.trim())
    .filter((line) => line && !line.startsWith(";") && !line.startsWith("#"));

/** Unicode's own line breaks (written as codes, so no editor turns them into real ones). */
const UNICODE_BREAK = new RegExp(`[${String.fromCharCode(0x2028)}${String.fromCharCode(0x2029)}]`);

/** The keys in a repo's .npmrc that aren't on the allowed list (a line Vergil can't read counts too). */
export function refusedNpmrcKeys(text) {
  const refused = [];
  // Unicode's own line breaks: npm and Vergil might read them differently, so such a file isn't read at all.
  if (UNICODE_BREAK.test(text)) refused.push("(an unusual line break)");
  for (const line of settingLines(text)) {
    const key = keyOf(line);
    // "//registry.example.com/:_authToken" (a login for one registry) and "@scope:registry" are allowed.
    const ok = key && (NPMRC_ALLOWED.has(key) || key.startsWith("//") || /^@[\w.-]+:registry$/.test(key));
    const name = key || line.replace(/^["']|["']$/g, "").replace(/\[\]$/, "").toLowerCase() || line;
    if (!ok && !refused.includes(name)) refused.push(name);
  }
  return refused;
}

/**
 * The keys that stop npm audit (the launch check). The same as for running a repo's commands, plus a registry for one
 * group of packages ("@scope:registry"): npm audit can ask that registry about those packages while working out the
 * fixes (code review, M5), which would send the app's package names to a server that isn't npm's.
 */
export function auditRefusedKeys(text) {
  const refused = refusedNpmrcKeys(text);
  for (const line of settingLines(text)) {
    const key = keyOf(line);
    if (/^@[\w.-]+:registry$/.test(key) && !refused.includes(key)) refused.push(key);
  }
  return refused;
}
