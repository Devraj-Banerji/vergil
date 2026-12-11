// npm audit's answer, read and put in plain words, for the launch check (/vergil:launch). Pure: it never runs npm
// (lib/run.mjs does that, after the user's yes) and never reaches the network. npm's answer comes from outside the
// computer, so every piece of text from it is cleaned with `plain` before Claude reads it.
import { plain } from "./text.mjs";

const SEVERITIES = ["critical", "high", "moderate", "low", "info"];
/** How bad each level is, in plain words. */
const SEVERITY_WORDS = { critical: "critical", high: "high", moderate: "medium", low: "low", info: "for information" };
/** At most this many packages are listed one by one. */
export const MAX_ITEMS = 8;
/** npm's error codes when it can't reach the registry. */
const OFFLINE = /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ENETDOWN|EPROTO|CERT_|UNABLE_TO_|SELF_SIGNED|E5\d\d|E4\d\d)/;

const rank = (s) => {
  const i = SEVERITIES.indexOf(s);
  return i < 0 ? SEVERITIES.length : i;
};
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * npm audit's JSON (npm 7 and later) read into { items, counts, shipped } or { error, summary }.
 * Each item: { name, severity, direct, title, more, url, through, fix }:
 * - title: the worst of its own holes; `more`: how many other holes it has;
 * - through: the packages it gets its holes from, when they aren't its own;
 * - fix: "auto" (npm audit fix), { version, major } (an update to that version), or null (no fix known).
 */
export function parseAudit(text) {
  let j;
  try {
    j = JSON.parse(String(text ?? ""));
  } catch {
    return { error: "unreadable" };
  }
  if (!isObject(j)) return { error: "unreadable" };
  // (An empty code, or one made only of hidden characters, still counts as an error: code review, M5.)
  if (isObject(j.error)) return { error: plain(j.error.code ?? "", 40) || "unknown", summary: plain(j.error.summary ?? "", 200) };
  if (j.auditReportVersion !== 2 || !isObject(j.vulnerabilities)) return { error: isObject(j.advisories) ? "old-npm" : "unreadable" };
  const items = [];
  for (const [key, v] of Object.entries(j.vulnerabilities)) {
    if (!isObject(v)) continue;
    const via = Array.isArray(v.via) ? v.via : [];
    const own = via.filter(isObject).sort((a, b) => rank(a.severity) - rank(b.severity));
    const through = via.filter((x) => typeof x === "string").map((x) => plain(x, 60));
    const fa = v.fixAvailable;
    const fix = fa === true ? "auto" : isObject(fa) && typeof fa.version === "string" ? { name: plain(fa.name ?? key, 60), version: plain(fa.version, 30), major: fa.isSemVerMajor === true } : null;
    items.push({
      name: plain(v.name ?? key, 60),
      severity: SEVERITIES.includes(v.severity) ? v.severity : "info",
      direct: v.isDirect === true,
      title: own.length ? plain(own[0].title ?? "", 140) : "",
      more: Math.max(0, own.length - 1),
      url: own.length && typeof own[0].url === "string" && /^https:\/\//.test(own[0].url) ? plain(own[0].url, 100) : "",
      through,
      fix,
    });
  }
  items.sort((a, b) => rank(a.severity) - rank(b.severity) || Number(b.direct) - Number(a.direct) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const counts = {};
  for (const s of SEVERITIES) counts[s] = items.filter((i) => i.severity === s).length;
  const deps = isObject(j.metadata?.dependencies) ? j.metadata.dependencies : {};
  const shipped = Number.isInteger(deps.prod) ? deps.prod : null;
  return { items, counts, shipped };
}

/** One line for each way npm audit can fail, in plain words. */
function errorText(r) {
  if (r.error === "ENOLOCK") return "npm audit needs npm's lockfile (package-lock.json), and this app has none, so nothing was checked.";
  if (r.error === "old-npm") return "This computer's npm is too old for Vergil to read its answer (npm 7 or later is needed), so nothing was checked.";
  if (r.error === "unreadable") return "npm audit's answer couldn't be read, so Vergil can't say whether your packages have known security holes.";
  if (OFFLINE.test(r.error)) return "npm audit couldn't reach npm (no internet connection, or npm isn't answering), so nothing was checked. Try again later.";
  return `npm audit couldn't finish (${r.error}${r.summary ? `: ${r.summary}` : ""}), so nothing was checked.`;
}

/**
 * The plain-words report of a runAudit result ({ ran, note, timedOut, stdout, stdoutCut }). npm's own list decides
 * what is a known hole; Vergil only reports it ("sure": npm's database lists it).
 */
export function formatAudit(run) {
  const head = "npm audit (npm's public list of known security holes in packages):";
  if (!run?.ran) return `${head} not run. ${plain(run?.note ?? "", 300)}\n`;
  if (run.timedOut) return `${head} npm took more than a minute, so Vergil stopped it. Nothing was checked; try again later.\n`;
  if (run.stdoutCut) return `${head} npm's answer was too big for Vergil to read. Run "npm audit" yourself to see it.\n`;
  const r = parseAudit(run.stdout);
  if (r.error) return `${head} ${errorText(r)}\n`;
  const devNote = "Tools used only while building weren't checked.";
  if (!r.items.length) return `${head} no known security holes in the ${r.shipped ? `${r.shipped} ` : ""}packages your app ships. ${devNote}\n`;
  const levels = Object.entries(r.counts)
    .filter(([, n]) => n)
    .map(([s, n]) => `${n} ${SEVERITY_WORDS[s]}`)
    .join(", ");
  const of = r.shipped ? `${r.items.length} of the ${r.shipped} packages` : `${r.items.length} of the packages`;
  const out = [`${head} ${of} your app ships have known security holes (${levels}). Sure: npm's database lists them. ${devNote}`];
  r.items.slice(0, MAX_ITEMS).forEach((i, k) => {
    const what = i.title ? `"${i.title}"${i.more ? ` and ${i.more} more` : ""}` : i.through.length ? `through ${i.through.slice(0, 3).join(", ")}` : "a known hole";
    const fix =
      i.fix === "auto"
        ? `"npm audit fix" updates it`
        : i.fix
          ? `update ${i.fix.name} to ${i.fix.version}${i.fix.major ? " (a big update: test the app afterwards)" : ""}`
          : "no fix published yet";
    out.push(`${k + 1}. ${i.name} (${SEVERITY_WORDS[i.severity]}, ${i.direct ? "used by your app directly" : "used by another package"}): ${what}. Fix: ${fix}.${i.url ? ` ${i.url}` : ""}`);
  });
  if (r.items.length > MAX_ITEMS) out.push(`…and ${r.items.length - MAX_ITEMS} more: run "npm audit" to see them all.`);
  return out.join("\n") + "\n";
}
