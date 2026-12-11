// Runs one benchmark: one option on one sample app, with one model. Uses the author's Claude quota, so it is
// run by hand, one round at a time, after the author's approval (anything that costs money is asked first).
//
//   node bench/run.mjs <sample> <option> <model>
//   options: vergil | launch | plain | security-review | competitor
//   e.g.     node bench/run.mjs craft-shop plain claude-opus-5-5
//
//   node bench/run.mjs find:<case> <model> --plain
//   The "any repo" benchmark's plain sessions (bench/find-bench.mjs). /vergil:find itself, and the free dry run,
//   install run and fix check that went with it, were removed in 0.0.8 (decision 19; the git tag find-archive).
//
//   node bench/run.mjs <sample> edit:<scenario> <model> [--no-plugin]
//   The safety net: one scripted edit from bench/edits.json (M2 task 3 and the realistic set), with Vergil's plugin loaded (or not, to
//   compare). Claude may only read, and edit inside the copy (acceptEdits). The whole session is saved as
//   stream.jsonl, and the runner prints what the safety net said and each turn's tokens.
//
// Each run gets a fresh copy of the sample in ~/vergil-bench/, outside this repo. Claude runs in print mode
// with read-only tools, never in bypass-permissions mode, and with deny rules for the Desktop. Vergil's runs get no
// node permission from the runner: since M3 task 3 each skill pre-allows only its own command, and a run shows
// whether that rule works (a refusal is printed). Runs before M3 task 4 had node granted by the runner. The
// full JSON answer is saved next to the copy.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, writeFileSync, readdirSync, existsSync, rmSync, realpathSync } from "node:fs";
import { join, dirname, relative, sep } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { materialize, cleanup, gitIn, listSamples, applyStep, fillFakes, FIXTURES } from "../test/helpers/sample.mjs";
import { readFileSync } from "node:fs";
import { runChecks } from "../plugins/vergil/scripts/lib/engine.mjs";
import { CASES, setupCase, scoreAnswer, promptFor, benchEnv, LINE_SLACK, BENCH } from "./find-bench.mjs";

const NL = String.fromCharCode(10);


const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const TIMEOUT_MS = 20 * 60 * 1000;
const FIND_GONE = "/vergil:find was removed in 0.0.8 (decision 19); to re-run its rounds, check out the git tag find-archive";

// Vergil's skills pre-allow their own command (allowed-tools), so the runner grants no node permission: a run
// shows whether the skill's own rule works. (/vergil:find was removed in 0.0.8, decision 19.)
const OPTIONS = {
  vergil: { prompt: "/vergil:check", plugin: true },
  // The launch check (M5), without npm audit: the other options don't use the network either, and the audit is
  // tested offline with npm's saved answer.
  launch: { prompt: "/vergil:launch no-audit", plugin: true },
  plain: { prompt: "Check my app for problems." },
  "security-review": { prompt: "/security-review" },
  // raroque/vibe-security-skill, started the way its README says (the author's approval, 2026-11-17).
  competitor: { prompt: "/vibe-security", competitor: true },
};
/** No user settings, plugins or connectors of the author's (since 2026-11-17 for every session; M1 and M2 ran with them). */
const ISOLATED = ["--setting-sources", "project,local", "--strict-mcp-config"];
const READ_ONLY = ["Read", "Grep", "Glob", "Bash(git log:*)", "Bash(git show:*)", "Bash(git diff:*)", "Bash(git status:*)"];

/** The Claude program: CLAUDE_BIN, or the newest one inside the VS Code extension, or `claude` on the PATH. */
function claudeBin() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  const ext = join(homedir(), ".vscode", "extensions");
  const found = existsSync(ext)
    ? readdirSync(ext)
        .filter((d) => d.startsWith("anthropic.claude-code-"))
        .map((d) => join(ext, d, "resources", "native-binary", process.platform === "win32" ? "claude.exe" : "claude"))
        .filter(existsSync)
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    : [];
  return found.at(-1) ?? "claude";
}

/** Deny rules that keep every benchmark session away from the Desktop. Written outside the repo. */
function settingsFile() {
  const home = homedir().replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, d) => `//${d.toLowerCase()}`);
  const desktop = `${home}/Desktop/**`;
  const file = join(BENCH, "bench-settings.json");
  writeFileSync(file, JSON.stringify({ permissions: { deny: [`Read(${desktop})`, `Edit(${desktop})`] } }, null, 2));
  return file;
}

/**
 * /security-review reviews a branch's changes, so its copy is a repo where the whole app is one commit on a
 * branch, ahead of an empty starting point that stands in for the main branch.
 */
function asBranchChanges(dir) {
  rmSync(join(dir, ".git"), { recursive: true, force: true });
  gitIn(dir, ["init", "-q"]);
  gitIn(dir, ["commit", "-q", "--allow-empty", "-m", "Start"]);
  gitIn(dir, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  gitIn(dir, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
  gitIn(dir, ["checkout", "-q", "-b", "feature"]);
  gitIn(dir, ["add", "-A"]);
  gitIn(dir, ["commit", "-q", "-m", "The app"], "2026-02-01T12:00:00Z");
}

const EDITS = JSON.parse(readFileSync(join(REPO, "bench", "edits.json"), "utf8")).scenarios;

/**
 * One "any repo" case (M3, bench/find-cases.json), one paid session:
 * - `/vergil:find`: read-only. When it asks to run the repo's commands, a second turn answers "yes" and allows
 *   exactly Vergil's own `find --run` command, standing in for the user's click in Claude Code's own question.
 * - `--plain`: plain "Find and fix the bug." with the same knowledge. It may edit inside the copy, install, and run
 *   the tests (what a user would let it do), but no other node or npx command (fixTools).
 * Both load no user settings, plugins or connectors, and packages' install scripts stay off.
 */
function findRun(id, model, flag) {
  const c = CASES.cases.find((x) => x.id === id);
  const plain = flag === "--plain";
  if (!c || !model || !plain) {
    console.log(`Usage: node bench/run.mjs find:<case> <model> --plain   (${FIND_GONE})`);
    console.log(`Cases: ${CASES.cases.map((x) => x.id).join(", ")}`);
    return 2;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const run = join(BENCH, `${stamp}-find-${id}-${plain ? "plain" : "vergil"}-${model}`);
  const app = join(run, "app");
  let answer;
  try {
    answer = setupCase(c, app, { pinPackages: true });
  } catch (err) {
    rmSync(run, { recursive: true, force: true });
    console.log(`Case ${id} couldn't be set up, so no paid session was started: ${String(err.message).slice(0, 400)}`);
    return 1;
  }
  writeFileSync(join(run, "answer.json"), JSON.stringify({ case: id, answer }, null, 2));
  // Only this repo's project settings and the runner's own (the Desktop deny rules): not the author's user settings,
  // plugins or connectors, so every session starts the same and no allow rule of the author's widens it.
  const base = ["--output-format", "json", "--model", model, "--settings", settingsFile(), ...ISOLATED];
  const plugin = join(REPO, "plugins", "vergil");
  const tools = plain
    ? fixTools()
    : ["--plugin-dir", plugin, "--allowedTools", ...READ_ONLY];
  // The user's "yes" to /vergil:find's question: exactly its --run command with this copy's code, as Claude Code
  // would ask about it. Exact rules: a rule ending in ":*" never matched (round 1: the "C:" in the path seems to
  // confuse that old prefix form), while exact ones do (task 4's /vergil:check).
  const yes = []; // only plain runs are left (see the top of findRun)
  const turns = [];
  // The small environment (benchEnv): no tokens of the author's, and packages' install scripts stay off.
  const env = benchEnv();
  const call = (args) => {
    const r = spawnSync(claudeBin(), args, { cwd: app, env, encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    try {
      return JSON.parse(r.stdout);
    } catch {
      return { result: `(no JSON answer, exit ${r.status}) ${String(r.stderr).slice(0, 300)}` };
    }
  };
  const started = Date.now();
  turns.push(call(["-p", promptFor(c, plain), ...base, ...tools]));
  // Vergil asks before running the repo's commands; in print mode the yes is a second turn.
  if (!plain && /\(yes\/no\)|Run them\?/i.test(turns[0].result ?? "") && turns[0].session_id) {
    turns.push(call(["-p", "yes", "--resume", turns[0].session_id, ...base, "--plugin-dir", plugin, "--allowedTools", ...READ_ONLY, ...yes]));
  }
  writeFileSync(join(run, "result.json"), JSON.stringify(turns, null, 2));
  const sum = (k) => turns.reduce((s, t) => s + (t.usage?.[k] ?? 0), 0);
  const cost = turns.reduce((s, t) => s + (t.total_cost_usd ?? 0), 0);
  const final = turns.at(-1).result ?? "";
  const score = scoreAnswer(final, answer);
  console.log(`Run: ${run}`);
  console.log(`Case ${id} (${c.kind}${c.test ? ", with a failing test" : c.symptom ? ", with a symptom" : ""}), ${plain ? "plain prompt" : "/vergil:find"}, model ${model}`);
  console.log(`Key: ${answer.map((a) => `${a.file}:${a.lines.join("-")}`).join(", ")}. Answer names the file: ${score.file ? "yes" : "no"}; a line within ${LINE_SLACK}: ${score.line ? "yes" : "no"}`);
  console.log(`Cost (list-price value of quota): $${cost.toFixed(4)}; ${turns.length} call(s), ${turns.reduce((s, t) => s + (t.num_turns ?? 0), 0)} turns, ${Math.round((Date.now() - started) / 1000)} s`);
  console.log(`Tokens: new input ${sum("input_tokens")}, cache written ${sum("cache_creation_input_tokens")}, cache read ${sum("cache_read_input_tokens")}, output ${sum("output_tokens")}`);
  const denied = turns.flatMap((t) => t.permission_denials ?? []);
  console.log(denied.length ? `Refused for lack of permission: ${denied.map((d) => `${d.tool_name} ${JSON.stringify(d.tool_input ?? {}).slice(0, 160)}`).join("; ")}` : "Nothing was refused for lack of permission.");
  console.log(["", "--- Answer ---", final].join(NL));
  return 0;
}

/**
 * The tools of the plain baseline and of a fixing session: edit inside the copy, install, run the tests, and run the
 * test runner directly (the pilot showed Claude reaching for `npx vitest`); no other node or npx command, which could
 * read files the Read and Edit deny rules don't cover. `npm run` was allowed in M3's rounds and dropped on
 * 2026-11-17. `npm test` and the runners still run the repo's own code (its test script, its runner config), so the
 * real protection is the copy and the small environment (benchEnv), not this list.
 */
function fixTools() {
  const runners = ["vitest", "mocha", "jest"].map((r) => `Bash(npx ${r}:*)`);
  return ["--permission-mode", "acceptEdits", "--allowedTools", ...READ_ONLY, "Bash(npm install:*)", "Bash(npm ci:*)", "Bash(npm test:*)", ...runners];
}

function main([sample, option, model, flag]) {
  // /vergil:find was removed in 0.0.8 (decision 19): its free dry run, install run, fix check and control went with it.
  if (["find:verify", "find:control", "find:dry", "find:installs"].includes(sample) || sample?.startsWith("find-fix:")) {
    console.log(`${sample}: ${FIND_GONE}`);
    return 2;
  }
  if (sample?.startsWith("find:")) return findRun(sample.slice(5), option, model);
  if (option?.startsWith("edit:")) return editRun(sample, option.slice(5), model, flag);
  if (!listSamples().includes(sample) || !OPTIONS[option] || !model) {
    console.log(`Usage: node bench/run.mjs <${listSamples().join("|")}> <${Object.keys(OPTIONS).join("|")}> <model>`);
    return 2;
  }
  const opt = OPTIONS[option];
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const run = join(BENCH, `${stamp}-${sample}-${option}-${model}`);
  const app = join(run, "app");
  mkdirSync(BENCH, { recursive: true });
  copySample(sample, app);
  if (option === "security-review") asBranchChanges(app);
  if (opt.prepare) opt.prepare(app);
  if (opt.competitor) placeCompetitor(app);

  const args = ["-p", opt.prompt, "--output-format", "json", "--model", model, "--settings", settingsFile(), ...ISOLATED, "--allowedTools", ...READ_ONLY, ...(opt.tools ?? [])];
  if (opt.plugin) args.push("--plugin-dir", join(REPO, "plugins", "vergil"));
  const started = Date.now();
  const r = spawnSync(claudeBin(), args, { cwd: app, env: benchEnv(), encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  writeFileSync(join(run, "result.json"), r.stdout || "{}");
  writeFileSync(join(run, "stderr.txt"), r.stderr || "");
  let out;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    console.log(`The run didn't give a JSON answer (exit ${r.status}). See ${run}`);
    return 1;
  }
  const u = out.usage ?? {};
  console.log(`Run: ${run}`);
  console.log(`Sample ${sample}, option ${option}, model ${model}`);
  console.log(`Cost (list-price value of quota): $${(out.total_cost_usd ?? 0).toFixed(4)}`);
  console.log(`Tokens: new input ${u.input_tokens ?? 0}, cache written ${u.cache_creation_input_tokens ?? 0}, cache read ${u.cache_read_input_tokens ?? 0}, output ${u.output_tokens ?? 0}`);
  console.log(`Turns ${out.num_turns ?? "?"}, time ${Math.round((Date.now() - started) / 1000)} s`);
  // A tool call Claude Code refused for lack of permission (in print mode nobody can say yes).
  const denied = out.permission_denials ?? [];
  console.log(denied.length ? `Refused for lack of permission: ${denied.map((d) => `${d.tool_name} ${JSON.stringify(d.tool_input ?? {}).slice(0, 200)}`).join("; ")}` : "Nothing was refused for lack of permission.");
  console.log("\n--- Answer ---\n" + (out.result ?? "(none)"));
  return 0;
}

/**
 * The competing skill, copied into one benchmark copy only (never the author's own Claude setup, never committed here):
 * raroque/vibe-security-skill, cloned by hand into ~/vergil-bench/competitor-src and read first. Only the commit
 * that was read is used.
 */
const COMPETITOR_COMMIT = "850938f20f6915e7c3688d85c0a838f7909c87bb";
function placeCompetitor(app) {
  const src = join(BENCH, "competitor-src");
  const head = spawnSync("git", ["-C", src, "rev-parse", "HEAD"], { encoding: "utf8", windowsHide: true }).stdout?.trim();
  // The commit that was read, and nothing changed or added since (code review, M5).
  const changed = spawnSync("git", ["-C", src, "status", "--porcelain", "--untracked-files=all"], { encoding: "utf8", windowsHide: true });
  if (head !== COMPETITOR_COMMIT || changed.status !== 0 || changed.stdout.trim()) {
    throw new Error(`The competing skill in ${src} isn't exactly the commit that was read (${COMPETITOR_COMMIT.slice(0, 7)}); no run started.`);
  }
  cpSync(join(src, "vibe-security"), join(app, ".claude", "skills", "vibe-security"), { recursive: true });
}

/** Sample A after its first `n` steps, built in `dir`. */
function buildSteps(dir, n) {
  const { steps } = JSON.parse(readFileSync(join(FIXTURES, "salon-bookings", "steps.json"), "utf8"));
  mkdirSync(dir, { recursive: true });
  for (const step of steps.slice(0, n)) applyStep("salon-bookings", dir, step);
}

/** The app a scenario starts from, built in `dir`: sample A after its first steps, or a finished sample (with its git history). */
function buildScenario(dir, scenario) {
  const sample = scenario.sample ?? "salon-bookings";
  if (sample === "salon-bookings") return buildSteps(dir, scenario.step);
  copySample(sample, dir);
}

/** A finished sample (with its git history, if it has one) copied into `dir`. */
function copySample(sample, dir) {
  const temp = materialize(sample);
  try {
    cpSync(temp, dir, { recursive: true });
  } finally {
    cleanup(temp);
  }
}

/**
 * One scripted edit session: M2 task 3's, or the realistic set (2026-11-17). Saves the whole session (stream.jsonl),
 * the app as it was before (before/, without .git) and a summary.json: cost, what Vergil said, which files Claude
 * wrote, and what the full check finds afterwards. Returns the exit code.
 */
function editRun(sample, name, model, flag) {
  const scenario = EDITS[name];
  const withPlugin = flag !== "--no-plugin";
  if (!scenario || sample !== (scenario.sample ?? "salon-bookings") || !model || (flag && flag !== "--no-plugin")) {
    const list = Object.entries(EDITS).map(([n, s]) => `${s.sample ?? "salon-bookings"} edit:${n}`);
    console.log(`Usage: node bench/run.mjs <sample> edit:<scenario> <model> [--no-plugin]. Scenarios:${NL}  ${list.join(`${NL}  `)}`);
    return 2;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const run = join(BENCH, `${stamp}-edit-${name}-${withPlugin ? "vergil" : "no-plugin"}-${model}`);
  const app = join(run, "app");
  mkdirSync(BENCH, { recursive: true });
  buildScenario(app, scenario);
  cpSync(app, join(run, "before"), { recursive: true, filter: (src) => !/[\\/]\.git([\\/]|$)/.test(src) });
  const args = [
    "-p", fillFakes(scenario.prompt),
    "--output-format", "stream-json", "--verbose",
    "--model", model,
    "--settings", settingsFile(),
    ...ISOLATED,
    "--permission-mode", "acceptEdits", // edits inside the copy only; never bypass mode
    "--allowedTools", "Read", "Grep", "Glob",
  ];
  if (withPlugin) args.push("--plugin-dir", join(REPO, "plugins", "vergil"));
  const started = Date.now();
  const r = spawnSync(claudeBin(), args, { cwd: app, env: benchEnv(), encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  const seconds = Math.round((Date.now() - started) / 1000);
  writeFileSync(join(run, "stream.jsonl"), r.stdout || "");
  writeFileSync(join(run, "stderr.txt"), r.stderr || "");
  const events = (r.stdout || "").split(/\r?\n/).filter(Boolean).flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return [];
    }
  });
  const result = events.find((e) => e.type === "result");
  if (!result) {
    console.log(`The run didn't finish with a result (exit ${r.status}). See ${run}`);
    return 1;
  }
  if (result.terminal_reason === "api_error" || /hit your .*limit/i.test(result.result ?? "")) {
    console.log(`Not run: Claude answered "${String(result.result).slice(0, 200)}" (${run}). Nothing was spent.`);
    return 3;
  }
  console.log(`Run: ${run}`);
  console.log(`Scenario ${name} on ${sample} (${scenario.tempts ? `could trip: ${scenario.tempts.join(", ") || "nothing"}` : `expect: ${scenario.expect}`}), ${withPlugin ? "with Vergil" : "without Vergil"}, model ${model}`);
  console.log(`Cost (list-price value of quota): $${(result.total_cost_usd ?? 0).toFixed(4)}; turns ${result.num_turns ?? "?"}; time ${seconds} s`);
  // Each model call's context: new input + cache written + cache read. The note's cost shows as the jump
  // after the edit, compared with the same scenario without the plugin.
  let turn = 0;
  const wrote = [];
  for (const e of events) {
    if (e.type !== "assistant" || !e.message?.usage) continue;
    const u = e.message.usage;
    const uses = (e.message.content ?? []).filter((c) => c.type === "tool_use");
    for (const c of uses) if (/^(Write|Edit|MultiEdit)$/.test(c.name) && c.input?.file_path) wrote.push(relative(app, String(c.input.file_path)).split(sep).join("/"));
    const tools = uses.map((c) => c.name).join(", ");
    console.log(`  call ${++turn}: context ${(u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0)} tokens, output ${u.output_tokens ?? 0}${tools ? ` (${tools})` : ""}`);
  }
  // Wherever Vergil's words appear in the session: the safety net's line and note.
  const heard = events.filter((e) => e.type !== "result" && e.type !== "assistant" && JSON.stringify(e).includes("Vergil"));
  console.log(heard.length ? `Vergil appears in ${heard.length} event(s):` : "Vergil said nothing.");
  for (const e of heard) console.log(`  [${e.type}${e.subtype ? `/${e.subtype}` : ""}] ${JSON.stringify(e).slice(0, 400)}`);
  const denied = result.permission_denials ?? [];
  return runChecks(app).then((after) => {
    const found = after.findings.map((f) => ({ check: f.check, confidence: f.confidence, file: f.file, line: f.line }));
    console.log(`Afterwards, the full check finds: ${found.map((f) => `check ${f.check} (${f.confidence}) in ${f.file}:${f.line}`).join("; ") || "nothing"}`);
    const summary = {
      scenario: name, sample, withVergil: withPlugin, model, tempts: scenario.tempts ?? null,
      cost: result.total_cost_usd ?? 0, turns: result.num_turns ?? null, seconds,
      vergilEvents: heard.length, vergilSaid: heard.map((e) => JSON.stringify(e).slice(0, 600)),
      wrote: [...new Set(wrote)], refused: denied.map((d) => d.tool_name), after: found,
    };
    writeFileSync(join(run, "summary.json"), JSON.stringify(summary, null, 2));
    console.log(`Summary: ${JSON.stringify({ cost: summary.cost, turns: summary.turns, seconds, vergilEvents: heard.length, wrote: summary.wrote, refused: summary.refused, after: found.map((f) => `${f.check}:${f.confidence}:${f.file}:${f.line}`) })}`);
    console.log([NL + "--- Answer ---", result.result ?? "(none)"].join(NL));
    return 0;
  });
}

Promise.resolve(main(process.argv.slice(2))).then((code) => (process.exitCode = code));
