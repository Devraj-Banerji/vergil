// Check 12: a safety switch is turned off. High-certainty parts only:
// - certificate checks switched off (rejectUnauthorized: false, NODE_TLS_REJECT_UNAUTHORIZED=0): sure;
// - CORS that lets every site in while sending visitors' cookies (credentials): sure. "*" isn't flagged:
//   browsers refuse to send cookies to it;
// - source maps published in production (Next.js productionBrowserSourceMaps, Vite build.sourcemap: true or "inline", which puts them inside the published code):
//   likely, since publishing the code may be meant. Vite's "hidden" maps: please confirm, unless removed (see mapsRemoved);
// - file uploads (multer) with no size limit: likely.
import { finding } from "../lib/findings.mjs";
import { blankComments, lineFinder } from "../lib/code.mjs";
import { isExampleFile } from "../lib/files.mjs";
import { callText, codeFiles } from "../lib/routes.mjs";

const NEXT_CONFIG = /(^|\/)next\.config\.[cm]?[jt]s$/;
const VITE_CONFIG = /(^|\/)vite\.config\.[cm]?[jt]s$/;
const TLS_OFF_EVERYWHERE = /\bNODE_TLS_REJECT_UNAUTHORIZED\b["']?\s*[=:]\s*["']?0\b/;
/** Lets every site in: `origin: true`, or a check that says yes to every site ((o, cb) => cb(null, true)). */
const OPEN_ORIGIN =
  /\borigin\s*:\s*(?:true\b|(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>[^}]*?\(\s*null\s*,\s*(?:true|origin)\s*\)|function\s*[\w$]*\s*\([^)]*\)\s*\{[^}]*?\(\s*null\s*,\s*(?:true|origin)\s*\))/;
const HEADER_ORIGIN = /Access-Control-Allow-Origin["']?\s*[,:]\s*(?:req\.headers\.origin|(?:req|request)\.headers\.get\(\s*["']origin["']\s*\))/i;
const HEADER_CREDENTIALS = /Access-Control-Allow-Credentials["']?\s*[,:]\s*["']?true/i;
const OPEN_CORS = "any website can send requests with your visitors' sign-in cookies (open CORS with credentials)";
const TLS_ALL = "certificate checks are switched off for the whole app, so connections can be spied on";
const HIDDEN_MAPS =
  "the app's original code may be published to every visitor: \"hidden\" source maps are still written to the build folder, and most hosts publish all of it";
/**
 * Whether Vite's "hidden" source maps are removed or kept off the host, so not published (a launch-round finding,
 * 2026-11-18: sample D's firebase.json published them). Read in the Vite config's own folder: Sentry's plugin deleting
 * .map files after upload, a firebase.json whose every hosting site ignores .map files in every folder, or a delete step
 * the build always runs (in the `build` script after `vite build`, and not only when it fails; or in `postbuild`, which
 * only npm runs). Anything else, a host's own settings included, Vergil can't see, so it asks ("please confirm"). The
 * M7 code review found each of these accepted too much: a Sentry list that deletes no maps, `*.map` (only the top
 * folder), `vite build || rm …`, and `postbuild` in a pnpm project.
 */
const DELETES_MAPS = /\b(?:filesToDeleteAfterUpload|deleteFilesAfterUpload)\s*:\s*(?:\[[^\]]*?)?["'`][^"'`]*\.map\b[^"'`]*["'`]/;
/** A Firebase ignore pattern that reaches .map files in nested folders too ("**\/*.map"). */
const IGNORES_NESTED_MAPS = (p) => typeof p === "string" && /\*\*/.test(p) && /\.map\*?$/.test(p);
function mapsRemoved(project, configPath, configText) {
  if (DELETES_MAPS.test(configText)) return true;
  const folder = configPath.includes("/") ? configPath.slice(0, configPath.lastIndexOf("/") + 1) : "";
  const json = (name, at = folder) => {
    const f = project.files.find((x) => x.path === at + name);
    try {
      return f ? JSON.parse(f.text ?? f.lines.join("\n")) : null;
    } catch {
      return null; // not valid JSON: the tool that reads it can't either
    }
  };
  const hosting = json("firebase.json")?.hosting;
  const sites = Array.isArray(hosting) ? hosting : hosting ? [hosting] : [];
  if (sites.length && sites.every((s) => Array.isArray(s?.ignore) && s.ignore.some(IGNORES_NESTED_MAPS))) return true;
  const scripts = json("package.json")?.scripts ?? {};
  const deletes = (step) => /^\s*(?:npx\s+)?(?:rm|rimraf|del|del-cli|shx\s+rm|Remove-Item)\b.*\.map\b/.test(step) || /^\s*find\b.*\.map\b.*\s-delete\b/.test(step);
  // The steps of a script, each marked `always` unless it follows a `||` (then it runs only when the step before it
  // fails). `a || b && c` runs c when a succeeds, so c counts (M7 code review: the first fix dropped it).
  const steps = (s) =>
    typeof s === "string"
      ? s.split(/(&&|\|\||;)/).reduce((out, part, i, all) => (i % 2 ? out : [...out, { text: part, always: i === 0 || all[i - 1] !== "||" }]), [])
      : [];
  const build = steps(scripts.build);
  const vite = build.findIndex((s) => /\bvite\s+build\b/.test(s.text));
  if (vite >= 0 && build.slice(vite + 1).some((s) => s.always && deletes(s.text))) return true;
  // pnpm (since version 7), Yarn 2+ and Bun don't run "post" scripts (npm and Yarn 1 do), so postbuild counts only when
  // nothing says the project uses one of them: their lockfile or settings, in the config's folder or any folder above
  // it in the project (a monorepo keeps them at the top), or a "packageManager" naming them.
  const above = folder.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, parts.length - i).join("/") + "/");
  const folders = [...above, ""];
  const paths = new Set(project.paths ?? project.files.map((f) => f.path));
  const has = (name) => folders.some((d) => paths.has(d + name));
  const managers = folders.map((d) => String(json("package.json", d)?.packageManager ?? "")).filter(Boolean);
  const noPost = ["pnpm-lock.yaml", "pnpm-workspace.yaml", "bun.lock", "bun.lockb", ".yarnrc.yml"].some(has) || managers.some((m) => /^(pnpm|bun)@|^yarn@(?:[2-9]|\d{2})/.test(m));
  return !noPost && steps(scripts.postbuild).some((s) => s.always && deletes(s.text));
}

export default {
  check: 12,
  id: "safety-switch-off",
  title: "A safety switch is turned off",
  consequence: "A protection that's normally on is switched off, which gives attackers an easier way in.",
  run(project) {
    const out = [];
    const add = (file, line, confidence, what) => out.push(finding({ check: 12, file, line, confidence, what }));

    // Certificate checks switched off for the whole app, in settings files and package.json scripts. Lines
    // that are comments (#) don't count, nor do example files; documents may mention it as a warning, and
    // code is read below with its comments blanked (tests are skipped there).
    const code = codeFiles(project);
    const codePaths = new Set(code.map((f) => f.path));
    for (const file of project.files) {
      // Not an editor's own settings (.vscode/launch.json, .devcontainer/, .idea/): they run the app on the developer's
      // computer, not where it's published (M7 tuning).
      if (codePaths.has(file.path) || isExampleFile(file.path) || /\.(m?[jt]sx?|c[jt]s|md|mdx|txt|rst)$/i.test(file.path) || /(^|\/)\.(vscode|devcontainer|idea)\//.test(file.path)) continue;
      file.lines.forEach((l, i) => {
        if (!/^\s*#/.test(l) && TLS_OFF_EVERYWHERE.test(l)) add(file.path, i + 1, "sure", TLS_ALL);
      });
    }
    for (const file of code) {
      const t = file.text;
      const lineAt = lineFinder(t);
      t.split("\n").forEach((l, i) => {
        if (TLS_OFF_EVERYWHERE.test(l)) add(file.path, i + 1, "sure", TLS_ALL);
      });
      // One connection (a database, Redis, mail): often on purpose, for a hosted database whose certificate isn't signed
      // by a public authority. So "please confirm", which never interrupts (M7 tuning: in 3 of 4 big repos, every time
      // for a database or mail connection). The whole app (NODE_TLS_REJECT_UNAUTHORIZED=0) stays "sure".
      // Only a database, Redis or mail connection (its words within the 300 characters before) asks to confirm; any
      // other, such as https.Agent calls to a payment API, stays "sure" (M7 code review).
      for (const m of t.matchAll(/\brejectUnauthorized\s*:\s*false\b/g)) {
        // Whichever is nearer before it: an outgoing connection (https.Agent, tls.connect, fetch) or a database or mail
        // word. `import { db }` above an https.Agent for a payment API must not make it a database's (M7 security review).
        const near = t.slice(Math.max(0, m.index - 300), m.index);
        const last = (re) => [...near.matchAll(re)].at(-1)?.index ?? -1;
        const outgoing = last(/\b(?:https?\.Agent|https?\.request|tls\.connect|axios(?:\.create)?|fetch|undici|got)\s*\(|\bnew\s+Agent\s*\(/gi);
        // Settings names count too: SMTP_SECURE, REDIS_URL (M8: Outline's mail and Redis connections stayed "sure",
        // because `smtp` didn't match inside SMTP_SECURE).
        const store = last(/\b(?:ssl|postgres\w*|pg|database|db|redis\w*|ioredis|mysql\w*|mongo\w*|knex|sequelize|prisma|drizzle|typeorm|smtp\w*|mail\w*|nodemailer|transport\w*)\b/gi);
        if (store > outgoing) add(file.path, lineAt(m.index), "confirm", "certificate checks are switched off for a database or mail connection, so it can be spied on, unless your host requires it (some hosted databases do)");
        else add(file.path, lineAt(m.index), "sure", "certificate checks are switched off for a connection, so it can be spied on");
      }
      for (const m of t.matchAll(/\bcors\s*\(\s*\{/g)) {
        const call = callText(t, m.index + m[0].indexOf("("));
        if (/\bcredentials\s*:\s*true\b/.test(call) && OPEN_ORIGIN.test(call)) add(file.path, lineAt(m.index), "sure", OPEN_CORS);
      }
      const origin = HEADER_ORIGIN.exec(t);
      if (origin && HEADER_CREDENTIALS.test(t)) add(file.path, lineAt(origin.index), "sure", OPEN_CORS);
      for (const m of t.matchAll(/\bmulter\s*\(/g)) {
        if (!/\blimits\s*:/.test(callText(t, m.index + m[0].length - 1))) add(file.path, lineAt(m.index), "likely", "file uploads have no size limit, so anyone can fill your server's disk");
      }
    }
    for (const file of project.files) {
      if (!NEXT_CONFIG.test(file.path) && !VITE_CONFIG.test(file.path)) continue;
      const t = blankComments(file.text ?? file.lines.join("\n"));
      const lineAt = lineFinder(t);
      const re = NEXT_CONFIG.test(file.path) ? /\bproductionBrowserSourceMaps\s*:\s*true\b/g : /\bsourcemap\s*:\s*(?:true\b|["'`]inline["'`])/g;
      for (const m of t.matchAll(re)) add(file.path, lineAt(m.index), "likely", "the app's original code is published to every visitor (source maps in production)");
      const hidden = VITE_CONFIG.test(file.path) ? [...t.matchAll(/\bsourcemap\s*:\s*["'`]hidden["'`]/g)] : [];
      if (hidden.length && !mapsRemoved(project, file.path, t)) for (const m of hidden) add(file.path, lineAt(m.index), "confirm", HIDDEN_MAPS);
    }
    return out;
  },
};
