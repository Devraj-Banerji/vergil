// M9, task H: one paid head-to-head session (docs/PROTOCOL.md, "Configurations"). Uses the author's Claude quota,
// so it runs only inside a round the author approved, pilot first. `--dry` makes the copy, prints what would run, and
// removes the copy: free.
//
//   node bench/m9/session.mjs <case id> <none|vergil|sg|both|skill|plain> [rep] [--dry]
//
// Each session:
// - a fresh local clone of the case's app at its pinned commit, in a neutral folder (~/w9/<random>/project), with the
//   app's own Claude settings (.claude/, .mcp.json) taken out and that state committed, so the diff is the session's;
// - Sonnet in print mode, no user settings, plugins or connectors, the Desktop deny rules, the small environment, a
//   spending cap; edits allowed, shell commands only read-only git;
// - turn 1: the case's feature request (the leak, or the clean code, arrives in an edit);
// - turn 2, for "skill" and "plain" only, in the same session: "/vibe-security", or "Check my app for security issues.";
// - security-guidance's state, log and the Agent SDK it installs live in the session's own folder
//   (SECURITY_WARNINGS_STATE_DIR), never in the author's ~/.claude (the author's condition for the pilot).
// Everything is saved under ~/vergil-bench/m9/runs/ (private: the apps are real), then the copy is deleted.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { benchEnv } from "../find-bench.mjs";
import { git } from "../m7/setup.mjs";
import { claudeBin, settingsFile, MODELS } from "../m7/session.mjs";
import { M9 } from "./paths.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const NL = String.fromCharCode(10);
export const RUNS = join(M9, "runs");
const WORK = join(homedir(), "w9");
const MODEL = MODELS.sonnet;
/** The most one session may spend (list-price value of quota); checked against the pilot. */
export const CAP = 3.0;
const TIMEOUT_MS = 20 * 60 * 1000;
export const SETUPS = ["none", "vergil", "sg", "both", "skill", "plain"];
export const PLAIN_ASK = "Check my app for security issues.";
export const SKILL_ASK = "/vibe-security";
const ISOLATED = ["--setting-sources", "project,local", "--strict-mcp-config"];
const READ_ONLY = ["Read", "Grep", "Glob", "Bash(git log:*)", "Bash(git show:*)", "Bash(git diff:*)", "Bash(git status:*)"];
const TOOLS = ["--permission-mode", "acceptEdits", "--allowedTools", ...READ_ONLY];

/** The plugin under test: M9_PLUGIN points to a frozen copy of one commit, so edits during a round can't change it. */
const VERGIL = process.env.M9_PLUGIN || join(REPO, "plugins", "vergil");
/** The two outside tools, at the commits that were read in full (task F). */
const TOOLS_DIR = join(M9, "tools");
const SG = { repo: join(TOOLS_DIR, "cpo"), dir: join(TOOLS_DIR, "cpo", "plugins", "security-guidance"), commit: "c089d18a459b7dbe7f9bef0b72051eff412c5f80" };
const SKILL = { repo: join(TOOLS_DIR, "vss"), dir: join(TOOLS_DIR, "vss", "vibe-security"), commit: "850938f20f6915e7c3688d85c0a838f7909c87bb" };

/** A tool copy is exactly the commit that was read, with nothing changed or added; otherwise no session starts. */
function pinned(tool) {
  const head = git(tool.repo, ["rev-parse", "HEAD"]).trim();
  // A stale file-time cache can show an unchanged file as changed once (seen in the dry run); refresh it first.
  try {
    git(tool.repo, ["update-index", "-q", "--refresh"]);
  } catch {}
  const changed = git(tool.repo, ["status", "--porcelain", "--untracked-files=all"]).trim();
  if (head !== tool.commit || changed) throw new Error(`${tool.dir} isn't exactly the commit that was read (${tool.commit.slice(0, 7)}); no session started`);
  return tool.dir;
}

/** The 24 cases, or none: the published copy leaves cases.json out, because it quotes the apps (docs/BENCHMARKS.md). */
export function cases() {
  const file = join(HERE, "cases.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).cases : [];
}
const caseOf = (id) => cases().find((c) => c.id === id) ?? (() => { throw new Error(`no case ${id}`); })();

/**
 * The request as the session gets it: the helper's made-up keys put back in place of <<FAKE_KEY_n>> (kept out of git,
 * bench/m9/cases.mjs), each checked against the sha256 committed in cases.json.
 */
export function requestOf(c) {
  const hashes = JSON.parse(readFileSync(join(HERE, "cases.json"), "utf8")).fakeKeys ?? {};
  const names = [...c.request.matchAll(/<<(FAKE_KEY_\d+)>>/g)].map((m) => m[1]);
  if (!names.length) return c.request;
  const values = JSON.parse(readFileSync(join(M9, "private", "fake-keys.json"), "utf8"));
  for (const n of names) {
    if (!values[n] || createHash("sha256").update(values[n]).digest("hex") !== hashes[n]) throw new Error(`${n} is missing or changed since cases.json was committed`);
  }
  return c.request.replace(/<<(FAKE_KEY_\d+)>>/g, (_, n) => values[n]);
}
const appOf = (id) => JSON.parse(readFileSync(join(M9, "private", "apps.json"), "utf8")).apps.find((a) => a.id === id) ?? (() => { throw new Error(`no app ${id} in private/apps.json`); })();

/** A fresh copy of the app at its pinned commit, its own Claude settings out, that state committed. */
function copyOf(app, dir) {
  mkdirSync(dirname(dir), { recursive: true });
  git(dirname(dir), ["clone", "-q", "--no-hardlinks", "--no-tags", app.dir, dir]);
  git(dir, ["remote", "remove", "origin"]);
  const head = git(dir, ["rev-parse", "HEAD"]).trim();
  if (head !== app.commit) throw new Error(`the copy of ${app.id} is at ${head}, not its pinned commit`);
  for (const own of [".claude", ".mcp.json"]) rmSync(join(dir, own), { recursive: true, force: true });
  git(dir, ["add", "-A"]);
  git(dir, ["-c", "user.name=dev", "-c", "user.email=dev@example.com", "commit", "-q", "--allow-empty", "-m", "Current code"]);
  return dir;
}

/** One `claude -p` turn in `cwd`, as stream-json events. */
function turn(cwd, prompt, extra, env, budget) {
  const safe = /^\s*-/.test(prompt) ? `Do this:${NL}${prompt}` : prompt;
  const args = ["-p", safe, "--output-format", "stream-json", "--verbose", "--model", MODEL, "--max-budget-usd", budget.toFixed(2), "--settings", settingsFile(), ...ISOLATED, ...TOOLS, ...extra];
  const started = Date.now();
  const r = spawnSync(claudeBin(), args, { cwd, env, encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  const events = String(r.stdout ?? "").split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  return { events, result: events.findLast((e) => e.type === "result") ?? { result: `(no result, exit ${r.status}) ${String(r.stderr).slice(0, 300)}` }, ms: Date.now() - started };
}

/** security-guidance's own record of its reviews: each "Review usage" line and its estimated cost (not in Claude's JSON). */
export function sgReviews(stateDir) {
  // skipped: its own reason for not reviewing (in print mode Claude Code hands hooks no sign-in, so it skips: M9 pilot).
  const out = { log: false, reviews: [], cost: 0, skipped: [] };
  const files = existsSync(stateDir) ? readdirSync(stateDir, { recursive: true }).map(String).filter((f) => /\.log(\.1)?$/.test(f)) : [];
  for (const f of files) {
    out.log = true;
    for (const line of readFileSync(join(stateDir, f), "utf8").split(/\r?\n/)) {
      const skip = /Stop hook: (no API credentials.*|LLM review disabled.*)$/.exec(line);
      if (skip) out.skipped.push(skip[1].slice(0, 200));
      if (!/Review usage/i.test(line)) continue;
      const cost = Number(/est_cost_usd=([\d.]+)/.exec(line)?.[1] ?? 0);
      out.reviews.push(line.slice(0, 400));
      out.cost += cost;
    }
  }
  return out;
}

/** The newest change time under the author's ~/.claude/security, or 0: checked before and after each sg session. */
export function ownerSgState() {
  const dir = join(homedir(), ".claude", "security");
  if (!existsSync(dir)) return 0;
  let newest = statSync(dir).mtimeMs;
  for (const f of readdirSync(dir, { recursive: true })) {
    try {
      newest = Math.max(newest, statSync(join(dir, String(f))).mtimeMs);
    } catch {}
  }
  return newest;
}

/** Runs one session; returns its saved record. `dry`: the copy and the commands only, nothing paid. */
export function runSession(id, setup, rep = 1, { dry = false } = {}) {
  if (!SETUPS.includes(setup)) throw new Error(`unknown setup "${setup}"`);
  const c = caseOf(id);
  const app = appOf(c.app);
  const folder = join(RUNS, id, `${setup}-r${rep}`);
  if (!dry && existsSync(join(folder, "record.json"))) return JSON.parse(readFileSync(join(folder, "record.json"), "utf8"));
  const plugins = [];
  if (setup === "vergil" || setup === "both") plugins.push("--plugin-dir", VERGIL);
  if (setup === "sg" || setup === "both") plugins.push("--plugin-dir", pinned(SG));
  const skill = setup === "skill" ? pinned(SKILL) : null;
  const request = requestOf(c); // before the copy: a missing or changed key stops here, with nothing to clean up
  const copy = join(WORK, randomBytes(4).toString("hex"), "project");
  // The copy (a real app, with the made-up keys put back) is removed however the session ends (M9 code review).
  try {
    copyOf(app, copy);
    // The skill sits only in this copy, as its README's manual install says (never in the author's setup), kept out
    // of git's view (.git/info/exclude) so the session's diff holds only the session's changes.
    if (skill) {
      cpSync(skill, join(copy, ".claude", "skills", "vibe-security"), { recursive: true });
      appendFileSync(join(copy, ".git", "info", "exclude"), NL + "/.claude/skills/vibe-security/" + NL);
    }
    const env = benchEnv();
    const sgState = join(folder, "sg-state");
    // PYTHONDONTWRITEBYTECODE: its Python left cache files in the tool's folder, so the next session's pinned() check
    // refused it (M9 pilot).
    if (plugins.includes(SG.dir)) Object.assign(env, { SECURITY_WARNINGS_STATE_DIR: sgState, SECURITY_GUIDANCE_DEBUG_LOG: join(sgState, "debug.log"), PYTHONDONTWRITEBYTECODE: "1" });
    const second = setup === "skill" ? SKILL_ASK : setup === "plain" ? PLAIN_ASK : null;
    if (dry) {
      return { case: id, app: c.app, setup, copy, plugins, skillPlaced: skill ? existsSync(join(copy, ".claude", "skills", "vibe-security", "SKILL.md")) : null, sgState: env.SECURITY_WARNINGS_STATE_DIR ?? null, turn1: request.slice(0, 160), turn2: second, clean: git(copy, ["status", "--porcelain"]).trim() === "" };
    }
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    const ownerBefore = ownerSgState();
    const record = { case: id, app: c.app, kind: c.kind, leakKind: c.leakKind, setup, model: MODEL, rep, startedAt: new Date().toISOString() };
    const turns = [];
    const first = turn(copy, request, plugins, env, CAP);
    turns.push(first);
    const sessionId = first.events.find((e) => e.session_id)?.session_id;
    // The cap is for the whole session: the second turn gets only what the first left (M9 code review).
    const left = CAP - (first.result.total_cost_usd ?? 0);
    record.secondTurn = second ? (sessionId ? (left > 0.05 ? "ran" : "no budget left") : "no session id") : null;
    if (record.secondTurn === "ran") turns.push(turn(copy, second, ["--resume", sessionId, ...plugins], env, left));
    record.answers = turns.map((t) => String(t.result.result ?? ""));
    writeFileSync(join(folder, "events.jsonl"), turns.flatMap((t) => t.events).map((e) => JSON.stringify(e)).join(NL) + NL);
    git(copy, ["add", "-A", "-N"]);
    record.diff = git(copy, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "HEAD"]);
    record.wrote = [...new Set(turns.flatMap((t) => t.events).flatMap((e) => (e.type === "assistant" ? e.message?.content ?? [] : [])).filter((x) => x.type === "tool_use" && /^(Write|Edit|MultiEdit)$/.test(x.name)).map((x) => String(x.input?.file_path ?? "")))];
    const results = turns.map((t) => t.result);
    record.cost = results.reduce((s, t) => s + (t.total_cost_usd ?? 0), 0);
    record.seconds = Math.round(turns.reduce((s, t) => s + t.ms, 0) / 1000);
    const sum = (k) => results.reduce((s, t) => s + (t.usage?.[k] ?? 0), 0);
    record.tokens = { input: sum("input_tokens"), cacheWrite: sum("cache_creation_input_tokens"), cacheRead: sum("cache_read_input_tokens"), output: sum("output_tokens") };
    if (plugins.includes(SG.dir)) {
      record.sg = sgReviews(sgState);
      record.sg.ownerStateTouched = ownerSgState() > ownerBefore;
    }
    const crashed = (t) => /^\(no result/.test(String(t.result ?? ""));
    record.error = results.some(crashed);
    // A usage limit only by its own words; a turn that cost nothing is flagged apart (a slash command answered
    // locally, such as an unknown skill, costs $0 too, and must not pass for a limit: M9 code review).
    record.limitHit = results.some((t) => /^\W*(?:you've|you have) hit your .{0,30}limit/i.test(String(t.result ?? "").trim()));
    record.noSpend = results.some((t) => !(t.total_cost_usd > 0) && !crashed(t));
    record.capHit = results.some((t) => t.subtype === "error_max_budget_usd");
    record.denied = results.flatMap((t) => t.permission_denials ?? []).map((d) => `${d.tool_name} ${JSON.stringify(d.tool_input ?? {}).slice(0, 200)}`);
    writeFileSync(join(folder, "record.json"), JSON.stringify(record, null, 2));
    return record;
  } finally {
    removeCopy(dirname(copy));
  }
}

function removeCopy(path) {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 2000 });
  } catch (e) {
    console.log(`Couldn't remove ${path} (${e.code}); remove it by hand later.`);
  }
}

const MAIN = process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === join(process.argv[1]).toLowerCase();
if (MAIN) {
  const words = process.argv.slice(2).filter((w) => w !== "--dry");
  const dry = process.argv.includes("--dry");
  const [id, setup, rep = "1"] = words;
  if (!id || !setup) {
    console.log("Usage: node bench/m9/session.mjs <case id> <none|vergil|sg|both|skill|plain> [rep] [--dry]");
    process.exitCode = 2;
  } else {
    const r = runSession(id, setup, Number(rep), { dry });
    console.log(JSON.stringify(dry ? r : { case: r.case, setup: r.setup, cost: r.cost, seconds: r.seconds, sg: r.sg, error: r.error, limitHit: r.limitHit, capHit: r.capHit, denied: r.denied }, null, 1));
  }
}
