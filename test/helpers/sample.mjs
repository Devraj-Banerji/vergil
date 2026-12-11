// Turns a sample app in fixtures/ into a real-looking project in a temporary folder.
// The committed samples hold placeholders such as {{FAKE:stripe_live}}; the fake keys are assembled here,
// from pieces, so that nothing in the repo looks like a real key to GitHub's secret scanning or any other
// scanner. The keys are made up and work nowhere.
// A sample with a history.json becomes a git repo, with the commits it lists (see makeHistory below).
import { readdirSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync, realpathSync } from "node:fs";
import { join, dirname, sep, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

export const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures");
const TEMP_PREFIX = "vergil-sample-";

/** A small fixed random generator, so every run makes the same fake keys. */
function generator(seedText) {
  let seed = 0;
  for (const ch of seedText) seed = (Math.imul(seed, 31) + ch.charCodeAt(0)) | 0;
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// No lower-case h, x or y, so a fake key can never contain "here", "xxxx" or "your" and look like a
// placeholder.
const CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefgijklmnopqrstuvwz0123456789";
/** Random letters and digits; always starts with a digit then a letter, so it looks random to the checker. */
export function rand(name, n, extra = "") {
  const next = generator(name);
  const chars = CHARS + extra;
  let s = String(Math.floor(next() * 10)) + "QWRT"[Math.floor(next() * 4)];
  while (s.length < n) s += chars[Math.floor(next() * chars.length)];
  return s;
}

const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
function jwt(name, role) {
  const header = b64({ alg: "HS256", typ: "JWT" });
  const payload = b64({ iss: "supabase", ref: rand(`${name}-ref`, 20).toLowerCase(), role, iat: 1767225600, exp: 2082758400 });
  return `${header}.${payload}.${rand(`${name}-sig`, 43, "-_")}`;
}

/** Every fake key a sample may ask for. Prefixes are split so no scanner matches this file. */
export const FAKES = {
  stripe_live: () => "sk" + "_live_" + rand("stripe_live", 32),
  stripe_live_old: () => "sk" + "_live_" + rand("stripe_live_old", 32),
  stripe_test: () => "sk" + "_test_" + rand("stripe_test", 32),
  stripe_publishable: () => "pk" + "_live_" + rand("stripe_publishable", 32),
  stripe_webhook: () => "wh" + "sec_" + rand("stripe_webhook", 32),
  openai: () => "sk" + "-proj-" + rand("openai", 48, "-_"),
  anthropic: () => "sk" + "-ant-" + "api03-" + rand("anthropic", 48, "-_"),
  github: () => "gh" + "p_" + rand("github", 36),
  firebase_web: () => "AI" + "za" + rand("firebase_web", 35, "-_"),
  gemini: () => "AI" + "za" + rand("gemini", 35, "-_"),
  supabase_anon: () => jwt("supabase_anon", "anon"),
  supabase_service: () => jwt("supabase_service", "service_role"),
  db_password: () => rand("db_password", 20),
};

/** Replaces every {{FAKE:name}} in a text. An unknown name is an error, so a typo can't hide. */
export function fillFakes(text) {
  return text.replace(/\{\{FAKE:([a-z_]+)\}\}/g, (_, name) => {
    if (!FAKES[name]) throw new Error(`unknown fake key "${name}"`);
    return FAKES[name]();
  });
}

/** The names of all samples (folders in fixtures/ that have an answer key). */
export function listSamples() {
  return readdirSync(FIXTURES, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(FIXTURES, e.name, "expected.json")))
    .map((e) => e.name)
    .sort();
}

export function answerKey(name) {
  return JSON.parse(readFileSync(join(FIXTURES, name, "expected.json"), "utf8"));
}

/**
 * A sample's own .gitignore is stored as "_gitignore": as a real .gitignore it would also apply inside this
 * repo and hide the sample's .env.local files from git, so CI would get a different sample.
 */
const STORED_NAMES = { _gitignore: ".gitignore" };

function copyFilled(from, to) {
  mkdirSync(to, { recursive: true });
  for (const e of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, e.name);
    const dest = join(to, STORED_NAMES[e.name] ?? e.name);
    if (e.isDirectory()) copyFilled(src, dest);
    else if (e.isFile()) writeFileSync(dest, fillFakes(readFileSync(src, "utf8")));
  }
}

/** A new, empty temporary folder that cleanup() may delete. */
export function emptySampleDir() {
  return realpathSync(mkdtempSync(join(tmpdir(), TEMP_PREFIX)));
}

/** The files in a folder, as relative paths with "/" and their stored names (_gitignore → .gitignore). */
function storedFiles(from, prefix = "") {
  return readdirSync(from, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? storedFiles(join(from, e.name), `${prefix}${e.name}/`) : e.isFile() ? [[`${prefix}${e.name}`, `${prefix}${STORED_NAMES[e.name] ?? e.name}`]] : [],
  );
}

/**
 * Plays one step of fixtures/<name>/steps.json into `dir`: copies the finished files it names from app/,
 * then its unfinished files from its folder, filled like the app. Returns the paths it wrote, as the
 * project sees them.
 */
export function applyStep(name, dir, step) {
  const written = new Set();
  const copy = (src, stored) => {
    mkdirSync(dirname(join(dir, stored)), { recursive: true });
    writeFileSync(join(dir, stored), fillFakes(readFileSync(src, "utf8")));
    written.add(stored);
  };
  for (const p of step.app ?? []) copy(join(FIXTURES, name, "app", p), STORED_NAMES[p] ?? p);
  if (step.files) for (const [p, stored] of storedFiles(join(FIXTURES, name, step.files))) copy(join(FIXTURES, name, step.files, p), stored);
  return [...written].sort();
}

/** The sample's finished app as { path: filled text }, for comparing a folder with it. */
export function appFiles(name) {
  const app = join(FIXTURES, name, "app");
  return Object.fromEntries(storedFiles(app).map(([p, stored]) => [stored, fillFakes(readFileSync(join(app, p), "utf8"))]));
}

/**
 * Git settings for the samples' repos and for checking them: the computer's own git settings are left out
 * (a global ignore list or commit signing would change the samples), so every computer gets the same.
 */
export const HERMETIC_GIT = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

/** Runs git in a sample folder, as a fixed made-up author, with the commit time given. */
export function gitIn(dir, args, date = "2026-01-05T12:00:00Z") {
  const env = {
    ...process.env,
    ...HERMETIC_GIT,
    GIT_AUTHOR_NAME: "Sample Builder",
    GIT_AUTHOR_EMAIL: "builder@example.com",
    GIT_COMMITTER_NAME: "Sample Builder",
    GIT_COMMITTER_EMAIL: "builder@example.com",
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  };
  const settings = ["-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main"];
  return execFileSync("git", [...settings, ...args], { cwd: dir, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** Deletes everything in a folder except its .git folder. */
function emptyExceptGit(dir) {
  for (const e of readdirSync(dir)) if (e !== ".git") rmSync(join(dir, e), { recursive: true, force: true });
}

/**
 * Builds the sample's git history from fixtures/<name>/history.json:
 *   { "steps": [{ "message": "...", "files": "history/1-first", "delete": ["a.ts"] }], "current": "commit" }
 * Each step copies a folder of files in (filled like the app), deletes paths, and commits everything
 * that isn't ignored. Then the folder is made exactly the app as it is now; with "current": "commit" that
 * is committed too, otherwise it's left as changes not yet committed.
 */
function makeHistory(name, dir, history) {
  gitIn(dir, ["init", "-q"]);
  history.steps.forEach((step, i) => {
    if (step.files) copyFilled(join(FIXTURES, name, step.files), dir);
    for (const p of step.delete ?? []) rmSync(join(dir, p), { force: true });
    gitIn(dir, ["add", "-A"]);
    gitIn(dir, ["commit", "-q", "--allow-empty", "-m", step.message], `2026-01-${String(5 + i).padStart(2, "0")}T12:00:00Z`);
  });
  emptyExceptGit(dir);
  copyFilled(join(FIXTURES, name, "app"), dir);
  if (history.current === "commit") {
    gitIn(dir, ["add", "-A"]);
    gitIn(dir, ["commit", "-q", "--allow-empty", "-m", "The app as it is now"], "2026-02-01T12:00:00Z");
  }
}

/**
 * Copies sample `name` (its app/ folder) to a new temporary folder, with fake keys filled in. A sample with
 * a history.json becomes a git repo with that history.
 */
export function materialize(name) {
  const app = join(FIXTURES, name, "app");
  if (!existsSync(app)) throw new Error(`no sample called "${name}"`);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), TEMP_PREFIX)));
  const historyFile = join(FIXTURES, name, "history.json");
  if (existsSync(historyFile)) makeHistory(name, dir, JSON.parse(readFileSync(historyFile, "utf8")));
  else copyFilled(app, dir);
  return dir;
}

/** Deletes a folder made by materialize(), and nothing else. */
export function cleanup(dir) {
  const base = realpathSync(tmpdir()) + sep;
  const full = resolve(dir);
  const name = full.slice(base.length);
  if (!full.startsWith(base) || !name.startsWith(TEMP_PREFIX) || name.includes(sep)) {
    throw new Error(`refusing to delete ${dir}: not a Vergil sample folder`);
  }
  rmSync(full, { recursive: true, force: true });
}
