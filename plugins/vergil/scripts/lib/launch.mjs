// The launch check's free part (/vergil:launch): what a live app has to do first, what Vergil can't see, whether
// npm audit can run, and which files the review should read. Pure: it reads the project's files as text, runs
// nothing of the app and reaches no network (the user's code is untrusted data, and nothing leaves the computer). Fixed rules decide everything here; the
// model's review comes after, in the skill. Names from the project are cleaned with `plain` before Claude reads them.
import { readProject, importedFiles } from "./files.mjs";
import { codeFiles, TEST_FILE } from "./routes.mjs";
import { plain, quoted } from "./text.mjs";
import { auditRefusedKeys } from "./npmrc.mjs";
import { CONFIDENCE_WORDS } from "./findings.mjs";

/** Hosting files: the app is probably live, or about to be. [test, the host's name]. */
const HOSTS = [
  [(p) => p === "vercel.json", "Vercel"],
  [(p) => p === "netlify.toml", "Netlify"],
  // At the top or one folder down (server/Dockerfile), never a dev container's (code review, M5). Not
  // docker-compose.yml: in apps like these it usually starts a database on the developer's own computer.
  [(p) => /^([^/]+\/)?Dockerfile(\.[\w-]+)?$/.test(p) && !/^\.(devcontainer|github)\//.test(p), "Docker"],
  [(p) => p === "fly.toml", "Fly.io"],
  [(p) => p === "render.yaml", "Render"],
  [(p) => p === "railway.json" || p === "railway.toml", "Railway"],
  [(p) => p === "Procfile", "Heroku"],
  [(p) => p === "app.yaml", "Google App Engine"],
  [(p) => /^wrangler\.(toml|jsonc?)$/.test(p), "Cloudflare"],
  [(p) => p === ".replit", "Replit"],
  [(p) => p === "amplify.yml", "AWS Amplify"],
];
const isHostingFile = (p) => HOSTS.some(([t]) => t(p));

/** What each host keeps in its dashboard, out of Vergil's sight. */
const HOST_NOTES = {
  Vercel: "Vercel: the keys and settings set in its dashboard (Environment Variables), and whether preview links are open to anyone (Deployment Protection).",
  Netlify: "Netlify: the keys and settings set in its dashboard, and who can open deploy previews.",
  Docker: "Where your Docker image runs: the keys given to it there, and who can download the image.",
  Firebase: "Firebase Hosting: the settings and keys set in the Firebase console.",
};
const hostNote = (h) => HOST_NOTES[h] ?? `${h}: the keys and settings set in its dashboard.`;

/** Services, found from package names and files: [name, package names or a test on a path, the dashboard note]. */
const SERVICES = [
  ["Supabase", /^@supabase\//, (p) => /^supabase\//.test(p),
    "Supabase: tables, rules and storage buckets made in its dashboard instead of in supabase/migrations, and its sign-in settings (who may sign up, email confirmation, allowed redirect links)."],
  ["Firebase", /^(firebase|firebase-admin|@firebase\/.*)$/, (p) => /^(firebase\.json|firestore\.rules|storage\.rules|database\.rules\.json)$/.test(p),
    "Firebase: the rules actually published in the Firebase console, which can differ from the rules files here, and its sign-in settings."],
  ["Stripe", /^(stripe|@stripe\/.*)$/, null,
    "Stripe: the webhook address and its signing secret, and whether the app uses live or test keys where it runs."],
  ["AI", /^(openai|@anthropic-ai\/sdk|@google\/generative-ai|@google\/genai|groq-sdk|@mistralai\/mistralai|replicate|ai|@ai-sdk\/.*)$/, null,
    "Your AI provider: a monthly spending limit, set in its dashboard. Without one, a bill has no ceiling."],
  ["Email or SMS", /^(resend|twilio|@sendgrid\/mail|nodemailer|postmark|mailgun\.js|@vonage\/server-sdk)$/, null,
    "Your email or SMS service: its sending limits, and the address or number it sends from."],
];
/** AI services called by their web address, as Edge Functions often do. */
const AI_HOSTS = /\b(api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|api\.groq\.com|api\.mistral\.ai|openrouter\.ai|api\.together\.xyz|api\.deepseek\.com)\b/;

/** Database and storage rules. */
const RULES_FILE = /(^|\/)(supabase\/.*\.sql|firestore\.rules|storage\.rules|database\.rules\.json|[^/]*\.rules|schema\.prisma)$/;
const MIDDLEWARE = /^(src\/)?(middleware|proxy)\.[cm]?[jt]s$/;
const CODE = /\.(m|c)?[jt]sx?$/;
/** Browser code that changes data in the database directly (Lovable- and Firebase-style apps). */
const DATABASE = /supabase|firebase|firestore/i;
const PAGE_LIST = /<Route\b[^>]*\bpath=|\bcreate(Browser|Hash|Memory)?Router\s*\(/;
const BROWSER_WRITE = /\.(insert|update|upsert|delete)\s*\(|\.rpc\s*\(|\b(addDoc|setDoc|updateDoc|deleteDoc|runTransaction|writeBatch)\s*\(|\bstorage\s*\.\s*from\s*\(/;
/** Keys found by these checks need replacing at the provider once an app is live. */
const KEY_CHECKS = new Set([1, 2, 3, 11]);
/** At most this many files are listed for the review. */
export const MAX_REVIEW_FILES = 30;

/** Which provider a key belongs to, from the finding's words. */
const PROVIDERS = [
  [/stripe/i, "Stripe"], [/supabase/i, "Supabase"], [/anthropic/i, "Anthropic"], [/openai/i, "OpenAI"],
  [/\baws\b/i, "AWS"], [/github/i, "GitHub"], [/slack/i, "Slack"], [/\bnpm\b/i, "npm"], [/sendgrid/i, "SendGrid"],
  [/groq/i, "Groq"], [/hugging ?face/i, "Hugging Face"], [/replicate/i, "Replicate"], [/gemini|google/i, "Google"],
  [/firebase/i, "Firebase"], [/resend/i, "Resend"], [/twilio/i, "Twilio"],
];
const providerOf = (what) => PROVIDERS.find(([re]) => re.test(what))?.[1] ?? null;

/**
 * True when a finding means a real key has left the computer, so a live app must replace it (code review, M5: a
 * file that was never committed, or a setting that names no key, isn't one). Read from the rules' own wording, which
 * test/launch.test.mjs pins for every sample, so a reworded rule fails a test instead of changing the advice:
 * - check 1: a key in the code or an old commit;
 * - check 2: only an .env file "saved in git" or "saved in an old commit" (not one that's merely not excluded);
 * - check 3: a named setting that reaches the browser (`"NAME" holds…`, `… is a secret setting with a browser
 *   prefix`, `… is copied into the browser code…`), not the setting that names no key;
 * - check 11: a log line that prints a "secret setting" (the app's own key).
 */
function isKeyFinding(f) {
  if (!KEY_CHECKS.has(f.check)) return false;
  if (f.check === 2) return /^saved in (git|an old commit)\b/.test(f.what);
  if (f.check === 3) return /^"[^"]+" /.test(f.what);
  if (f.check === 11) return /\bsecret setting\b/.test(f.what);
  return true;
}
/** What a log line gives away that isn't the app's own key (a password, a secret value, a whole request): old logs to delete. */
function logLeak(f) {
  if (f.check !== 11 || isKeyFinding(f)) return null;
  if (/\bwhole request\b/.test(f.what)) return "whole requests (which can hold passwords or sign-in details)";
  if (/\bpassword\b/.test(f.what)) return "visitors' passwords";
  return "a secret value";
}

/**
 * At most `max` of `files`, taking one of each kind (`why`) in turn, so every kind gets a place; kept in their
 * original order.
 */
function takeInTurn(files, max) {
  if (files.length <= max) return files;
  const groups = new Map();
  for (const f of files) groups.set(f.why, [...(groups.get(f.why) ?? []), f]);
  const chosen = new Set();
  for (let i = 0; chosen.size < max; i++) {
    for (const g of groups.values()) if (g[i] && chosen.size < max) chosen.add(g[i]);
  }
  return files.filter((f) => chosen.has(f));
}

/** The project's package names, from every package.json outside installed packages. */
function packageNames(project) {
  const names = new Set();
  for (const f of project.files) {
    if (!/(^|\/)package\.json$/.test(f.path)) continue;
    try {
      const pkg = JSON.parse(f.text.charCodeAt(0) === 0xfeff ? f.text.slice(1) : f.text);
      for (const k of ["dependencies", "devDependencies", "optionalDependencies"]) {
        if (pkg && typeof pkg[k] === "object" && !Array.isArray(pkg[k])) for (const n of Object.keys(pkg[k] ?? {})) names.add(n);
      }
    } catch {
      // not valid JSON: its packages can't be named
    }
  }
  return names;
}

/** Package names used in import lines too (Deno's "npm:openai", "https://esm.sh/@supabase/supabase-js"). */
function importedPackages(project) {
  const names = new Set();
  for (const f of project.files) {
    if (!CODE.test(f.path)) continue;
    for (const m of f.text.matchAll(/\bfrom\s*["'](?:npm:|jsr:|https:\/\/esm\.sh\/)?((?:@[\w.-]+\/)?[\w.-]+)/g)) names.add(m[1]);
  }
  return names;
}

/**
 * The launch facts for the project at `root`, given the checker's result for it:
 * { hosts, keys, services, lock, review, reviewTotal, reviewLines, files }. Every name is the project's own and is
 * cleaned when formatted.
 */
export async function launchFacts(root, result) {
  // The files the checker already read, when it kept them (runChecks with keepProject), else read again.
  const project = result.project ?? (await readProject(root));
  const paths = project.paths;
  const hosts = [];
  for (const [test, name] of HOSTS) if (paths.some(test) && !hosts.includes(name)) hosts.push(name);
  const firebaseJson = project.files.find((f) => f.path === "firebase.json");
  if (firebaseJson && /"hosting"\s*:/.test(firebaseJson.text) && !hosts.includes("Firebase")) hosts.push("Firebase");
  const hostingFiles = paths.filter((p) => isHostingFile(p) || (p === "firebase.json" && hosts.includes("Firebase")));

  const pkgs = new Set([...packageNames(project), ...importedPackages(project)]);
  const services = [];
  for (const [name, pkg, file, note] of SERVICES) {
    const used = [...pkgs].some((n) => pkg.test(n)) || (file && paths.some(file)) || (name === "AI" && project.files.some((f) => CODE.test(f.path) && AI_HOSTS.test(f.text)));
    if (used) services.push({ name, note });
  }

  const keys = result.findings.filter(isKeyFinding).map((f) => ({ check: f.check, file: f.file, line: f.line, commit: f.commit ?? null, what: f.what, confidence: f.confidence, provider: providerOf(f.what) }));
  const logs = result.findings.filter(logLeak).map((f) => ({ file: f.file, line: f.line, what: logLeak(f) }));

  // Whether npm audit can run: the same test runAudit makes (a lockfile npm reads, and a .npmrc it may read).
  const hasPackage = paths.includes("package.json");
  const npmLock = ["package-lock.json", "npm-shrinkwrap.json"].find((p) => paths.includes(p)) ?? null;
  const otherLock = [["pnpm-lock.yaml", "pnpm"], ["yarn.lock", "yarn"], ["bun.lock", "bun"], ["bun.lockb", "bun"]].find(([p]) => paths.includes(p))?.[1] ?? null;
  const npmrc = project.files.find((f) => f.path === ".npmrc");
  const blocked = npmrc ? auditRefusedKeys(npmrc.text) : [];
  const lock = !hasPackage
    ? { kind: "none" }
    : npmLock && blocked.length
      ? { kind: "blocked", keys: blocked }
      : npmLock
        ? { kind: "npm", file: npmLock }
        : otherLock
          ? { kind: "other", tool: otherLock }
          : { kind: "missing" };

  // The review's files, each once: server code, browser code that writes to the database, Server Actions, middleware,
  // the page list, database rules, what the server code imports, hosting files. Listed by taking one of each kind in
  // turn, so 40 migrations can't crowd out the API routes (code review, M5).
  const byPath = new Map(project.files.map((f) => [f.path, f]));
  const picked = new Map(); // path -> why
  const add = (p, why) => {
    if (!picked.has(p) && byPath.has(p) && !TEST_FILE.test(p)) picked.set(p, why);
  };
  const server = codeFiles(project).filter((c) => c.handlers.length);
  for (const c of server) add(c.path, "server code");
  // (A Map's or a Set's .delete() isn't the database: only a file that talks to Supabase or Firebase counts.)
  for (const f of project.files) if (CODE.test(f.path) && BROWSER_WRITE.test(f.text) && DATABASE.test(f.text)) add(f.path, "changes data from the browser");
  for (const f of project.files) if (CODE.test(f.path) && /^\s*["']use server["']/.test(f.text)) add(f.path, "server code");
  for (const f of project.files) if (MIDDLEWARE.test(f.path)) add(f.path, "runs before every page");
  // A browser app's list of pages (React Router and the like): it shows which pages need a sign-in and lack one.
  for (const f of project.files) if (CODE.test(f.path) && PAGE_LIST.test(f.text)) add(f.path, "the app's pages, and who may open them");
  for (const f of project.files) if (RULES_FILE.test(f.path)) add(f.path, "database rules");
  const listed = new Set(paths);
  for (const c of server) for (const p of importedFiles(byPath.get(c.path), listed)) if (CODE.test(p)) add(p, "used by the server code");
  for (const p of hostingFiles) add(p, "hosting settings");
  const all = [...picked].map(([path, why]) => ({ path, why, lines: byPath.get(path).lines.length }));
  return {
    hosts,
    hostingFiles,
    keys,
    logs,
    services,
    lock,
    review: takeInTurn(all, MAX_REVIEW_FILES),
    reviewTotal: all.length,
    reviewLines: all.reduce((s, f) => s + f.lines, 0),
    files: project.files.length,
  };
}

/** The launch facts as text, for the skill (after the checker's own report). */
export function formatLaunch(facts) {
  const out = [];
  if (facts.hosts.length) {
    const files = facts.hostingFiles.slice(0, 6).map((p) => plain(p, 80, true)).join(", ");
    out.push("", `Live app: this app has hosting settings (${files}), so it may already be live.`);
    if (facts.keys.length) {
      out.push("- Replace these keys at the provider before anything else. Deleting them from the code doesn't undo the leak: anyone who saw them can still use them until they're replaced.");
      for (const k of facts.keys.slice(0, 10)) {
        const where = `${plain(k.file, 120, true)} line ${k.line}${k.commit ? `, in old commit ${plain(k.commit, 12)}` : ""}`;
        const at = k.provider ? `replace it at ${k.provider}` : "replace it at the service it belongs to";
        const logs = k.check === 11 ? " (logs on a live app are kept by the host, so treat it as seen)" : "";
        // A finding the checker isn't sure of keeps its word: replacing a key that wasn't one costs little.
        const sure = k.confidence === "sure" ? "" : ` (${CONFIDENCE_WORDS[k.confidence] ?? "likely"}: if it is a real key)`;
        out.push(`  - ${plain(k.what, 120)}, ${where}${sure}: ${at}${logs}.`);
      }
      if (facts.keys.length > 10) out.push(`  - …and ${facts.keys.length - 10} more in the checker's report above.`);
    } else {
      out.push("- Vergil found no leaked keys to replace.");
    }
    for (const l of facts.logs.slice(0, 5)) {
      out.push(`- ${plain(l.file, 120, true)} line ${l.line} writes ${l.what} to the logs. After the fix, delete the old logs where the app runs: hosts keep them.`);
    }
    out.push("- Try each fix on your computer or a preview first, and deploy it only once it works. New keys go in the host's settings, never in the code.");
  }
  out.push("", "Limitations: Vergil reads only the files in this folder, so it can't check settings kept in online dashboards. Check these by hand:");
  for (const h of facts.hosts) out.push(`- ${hostNote(h)}`);
  for (const s of facts.services) out.push(`- ${s.note}`);
  if (!facts.hosts.length && !facts.services.length) out.push("- Wherever the app will run: the keys and settings set there.");

  out.push("");
  if (facts.lock.kind === "npm") out.push(`Packages: npm audit can check ${facts.lock.file} against npm's public list of known security holes. It sends your package names and versions to npm (never your code), so it runs only after you say yes.`);
  else if (facts.lock.kind === "blocked") {
    const names = facts.lock.keys.slice(0, 5).map((k) => plain(k, 60)).join(", ");
    out.push(`Packages: npm audit can't run here: this app's npm settings file (.npmrc) has settings that could send npm's answer, or your npm login, somewhere else (${names}).`);
  } else if (facts.lock.kind === "other") out.push(`Packages: this app uses ${facts.lock.tool}, so Vergil's npm audit can't read its lockfile. Run "${facts.lock.tool} audit" yourself to check for packages with known security holes.`);
  else if (facts.lock.kind === "missing") out.push("Packages: there's no lockfile, so npm audit can't check the packages (see check 13).");
  else out.push("Packages: no package.json here, so there are no packages to check.");

  out.push("");
  if (!facts.review.length) {
    out.push(`Files for the review: Vergil found no server code, database rules or code that changes data (${facts.files} files in all).`);
  } else {
    out.push(`Files for the review (the code that decides who may do what): ${facts.reviewTotal} of ${facts.files} files, ${facts.reviewLines} lines.`);
    for (const f of facts.review) out.push(`- ${quoted(f.path, 160)} (${f.lines} lines): ${f.why}`);
    if (facts.reviewTotal > facts.review.length) out.push(`- …and ${facts.reviewTotal - facts.review.length} more of the same kinds.`);
  }
  return out.join("\n") + "\n";
}
