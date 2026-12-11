// The "any repo" benchmark (M3 tasks 5-6): sets up each case in bench/find-cases.json, works out its answer key, and
// scores an answer. M7 and M8 reuse its scoring (score.mjs) and its small environment (benchEnv).
// /vergil:find was removed in 0.0.8 (decision 19), and with it the free dry run, the install run, the fix check and
// the cheap-first evidence; they're kept in the git tag find-archive. bench/run.mjs still runs plain sessions:
//
//   node bench/run.mjs find:<case> <model> --plain   one paid session: plain "Find and fix the bug."
//
// Public repos come from ~/vergil-bench/repos/ (cloned with the author's approval) and are never committed here.
// What setting a case up does:
// - always: git (hooks off) and file edits only. Nothing of the repo runs. The dry run stops there, so it works
//   offline; its copies have no pinned lockfile, so its listed install command can differ from the other two modes.
// - for the install run and the paid sessions (author's approval for the repos' installs, 2026-11-16): a public repo with
//   no lockfile also gets one, written by npm as of a fixed date (see pinAsOf). That asks the npm registry for
//   package lists (names and versions leave the computer, as in any install); no package is downloaded and nothing
//   runs. If the registry can't be reached, the case "couldn't be set up" and no paid session starts.
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { materialize, cleanup, gitIn } from "../test/helpers/sample.mjs";
import { diffLines } from "./lib/diff.mjs";
import { unquotePath } from "../plugins/vergil/scripts/lib/git.mjs";
import { npmCli, cleanEnv, refusedNpmrcKeys } from "../plugins/vergil/scripts/lib/run.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const NL = String.fromCharCode(10);
export const BENCH = join(homedir(), "vergil-bench");
export const REPOS = join(BENCH, "repos");
export const CASES = JSON.parse(readFileSync(join(HERE, "find-cases.json"), "utf8"));
/** An answer counts when it names the right file and a line this close to the answer key. */
export const LINE_SLACK = 3;

/** What Claude Code itself needs beyond Vergil's small environment: Git Bash on Windows, its config folder, and a key
 * or token only if the computer signs in that way (this one signs in with a saved file, so neither is set). */
const CLAUDE_NEEDS = new Set(["CLAUDE_CODE_GIT_BASH_PATH", "CLAUDE_CONFIG_DIR", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"]);

/**
 * The environment every benchmark session gets (decided 2026-11-17): Vergil's own small one for a repo's commands
 * (cleanEnv: no tokens, install scripts off, npm can't be pointed at another program), plus only what Claude Code
 * needs. Nothing else of the author's, and nothing of the Claude Code session that started the runner (its
 * messaging token, session id), so a session steered by a cloned repo can't reach either.
 */
export function benchEnv(env = process.env) {
  const out = cleanEnv(env);
  for (const [k, v] of Object.entries(env)) if (typeof v === "string" && CLAUDE_NEEDS.has(k.toUpperCase())) out[k] = v;
  return out;
}

const SAFE_GIT = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];
const lines = (text) => text.split(/\r?\n/);
/** Text made safe to put in a regular expression. */
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`);

/** The answer key of an edit: per file, the line ranges it changed, in the broken file's numbering. */
function editAnswer(dir, edits) {
  const answer = [];
  const byFile = new Map();
  for (const e of edits) byFile.set(e.file, [...(byFile.get(e.file) ?? []), e]);
  for (const [file, list] of byFile) {
    const path = join(dir, ...file.split("/"));
    const before = readFileSync(path, "utf8");
    let after = before;
    for (const e of list) {
      if (!after.includes(e.from)) throw new Error(`case edit doesn't fit ${file}: ${e.from.slice(0, 60)}`);
      after = after.replace(e.from, () => e.to);
    }
    writeFileSync(path, after);
    // Removed lines carry their old number; `shift` turns it into the broken file's numbering.
    let shift = 0;
    for (const h of diffLines(lines(before), lines(after), 0)) {
      const added = h.lines.filter((l) => l.mark === "+").map((l) => l.n);
      const removed = h.lines.filter((l) => l.mark === "-");
      // A change that only removed lines sits where they were, in the new numbering.
      const at = added.length ? added : [Math.max(1, removed[0].n + shift)];
      answer.push({ file, lines: [Math.min(...at), Math.max(...at)] });
      shift += added.length - removed.length;
    }
  }
  return answer;
}

/** Paths a real fix also changes that aren't the bug: tests, docs, package and lock files, CI settings, types. */
const NOT_THE_BUG = ["test", "tests", "__tests__", "spec", "specs", ".github"]
  .map((d) => `:(exclude,glob)**/${d}/**`)
  .concat(["*.spec.*", "*.test.*", "*.md", "package.json", "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "*.d.ts"].map((f) => `:(exclude,glob)**/${f}`));

/** The answer key of a real fix: the old-version line ranges it changed, outside tests, docs and package files. */
export function fixAnswer(repoDir, fix) {
  const out = execFileSync(
    "git",
    [...SAFE_GIT, "-c", "core.quotePath=false", "-C", repoDir, "diff-tree", "-p", "-U0", "--no-ext-diff", "--no-textconv", "--no-color", `${fix}^`, fix, "--", ".", ...NOT_THE_BUG],
    { encoding: "utf8" },
  );
  const answer = [];
  let file = null;
  for (const l of lines(out)) {
    if (l.startsWith("--- ")) {
      const p = unquotePath(l.slice(4).replace(/\t$/, ""));
      file = p.startsWith("a/") ? p.slice(2) : null; // "/dev/null": a new file, no old lines
    }
    const m = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/.exec(l);
    if (m && file) {
      const start = Number(m[1]);
      const count = m[2] === undefined ? 1 : Number(m[2]);
      // count 0: lines were only added, after line `start`.
      answer.push({ file, lines: count ? [start, start + count - 1] : [start, start + 1] });
    }
  }
  return answer;
}

/** Joins ranges in the same file that touch or nearly touch, so the key stays readable. */
function merge(answer) {
  const out = [];
  for (const a of [...answer].sort((x, y) => (x.file < y.file ? -1 : x.file > y.file ? 1 : x.lines[0] - y.lines[0]))) {
    const last = out.at(-1);
    if (last && last.file === a.file && a.lines[0] <= last.lines[1] + 2 * LINE_SLACK) last.lines[1] = Math.max(last.lines[1], a.lines[1]);
    else out.push({ file: a.file, lines: [...a.lines] });
  }
  return out;
}

/** The day a commit was made, as git records it. */
const commitDate = (src, commit) => execFileSync("git", [...SAFE_GIT, "-C", src, "log", "-1", "--format=%cI", commit], { encoding: "utf8" }).trim();

/**
 * For a public-repo case with no lockfile: one written by npm as of `date` (npm's --before), so every later
 * install (npm ci) gets the same packages, whenever it runs. B cases use the day of the real fix, the packages the
 * developers had then; A cases use the day the cases were measured (CASES.packagesAsOf). Without it, a package
 * released later could break a repo's test runner between two runs.
 * - Only package lists are read from npm: --package-lock-only downloads no package and runs nothing.
 * - npm gets the same small environment as Vergil's own runner (none of the author's keys or tokens), and a repo
 *   whose own .npmrc has settings that runner refuses is refused here too.
 * - The lockfile is the benchmark's scaffolding, not part of the case: the copy's own .git/info/exclude (which no
 *   file of the repo controls) tells git to leave it out, so neither Vergil's compare nor `git status` shows it.
 */
function pinAsOf(dir, date) {
  if (existsSync(join(dir, "package-lock.json")) || existsSync(join(dir, "npm-shrinkwrap.json"))) return;
  const refused = existsSync(join(dir, ".npmrc")) ? refusedNpmrcKeys(readFileSync(join(dir, ".npmrc"), "utf8")) : [];
  if (refused.length) throw new Error(`the repo's .npmrc has settings Vergil refuses to run with: ${refused.slice(0, 3).join(", ")}`);
  const cli = npmCli();
  if (!cli) throw new Error("npm wasn't found next to Node");
  execFileSync(process.execPath, [cli, "install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund", `--before=${date}`], {
    cwd: dir,
    env: cleanEnv(),
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 5 * 60_000,
    windowsHide: true,
  });
  mkdirSync(join(dir, ".git", "info"), { recursive: true });
  appendFileSync(join(dir, ".git", "info", "exclude"), `${NL}/package-lock.json${NL}`);
}

/**
 * Sets case `c` up in the new folder `dir` and returns its answer key: [{ file, lines: [from, to] }].
 * A: the sample or repo, committed, then the breakage left uncommitted. B: the repo just before the fix, with the
 * fix's own new test committed on top when the case has one.
 */
export function setupCase(c, dir, { pinPackages = false } = {}) {
  mkdirSync(dirname(dir), { recursive: true });
  if (c.sample) {
    const temp = materialize(c.sample);
    try {
      cpSync(temp, dir, { recursive: true });
    } finally {
      cleanup(temp);
    }
    return merge(editAnswer(dir, c.edits));
  }
  const src = join(REPOS, c.repo);
  if (!existsSync(join(src, ".git"))) throw new Error(`${c.repo} isn't cloned in ${REPOS} (the author's approval comes first)`);
  // A local clone shares git's saved objects with the source by hard links; they never change, so that's safe.
  gitIn(dirname(dir), [...SAFE_GIT, "clone", "-q", "--no-checkout", "--no-recurse-submodules", src, dir]);
  gitIn(dir, [...SAFE_GIT, "checkout", "-q", "--detach", c.kind === "A" ? c.at : `${c.fix}^`]);
  if (pinPackages) pinAsOf(dir, c.kind === "A" ? CASES.packagesAsOf : commitDate(src, c.fix));
  if (c.kind === "A") return merge(editAnswer(dir, c.edits));
  const answer = merge(fixAnswer(src, c.fix));
  if (c.test) {
    gitIn(dir, [...SAFE_GIT, "checkout", "-q", c.fix, "--", ...c.test]);
    gitIn(dir, [...SAFE_GIT, "commit", "-q", "-m", "Add the failing test from the bug report"]);
  }
  return answer;
}

/**
 * Scores an answer's text against the key: { file, line }. `file`: the key's file is named, by its path or by its
 * name on its own (not inside another path, so test/utils.js isn't lib/utils.js). `line`: a line within
 * LINE_SLACK of the key is named with it, in any common way ("src/a.ts:12", "src/a.ts line 12",
 * "**src/a.ts**, line 12", "`src/a.ts` (around line 12)", "lines 10-14").
 */
export function scoreAnswer(text, answer) {
  const t = String(text ?? "");
  let file = false;
  let line = false;
  for (const a of answer) {
    const base = a.file.split("/").at(-1);
    const name = `(?:(?:\\./)?${escapeRegExp(a.file)}|(?<![\\w./-])${escapeRegExp(base)})(?![\\w.-])`;
    if (new RegExp(name, "i").test(t)) file = true;
    const re = new RegExp(`${name}(?::(\\d+)(?:-(\\d+))?|[^\\n\\d]{0,30}?\\blines?\\s+(\\d+)(?:\\s*(?:-|–|to|and)\\s*(\\d+))?)`, "gi");
    for (const m of t.matchAll(re)) {
      const from = Number(m[1] ?? m[3]);
      const to = Number(m[2] ?? m[4] ?? from);
      if (to >= a.lines[0] - LINE_SLACK && from <= a.lines[1] + LINE_SLACK) line = true;
    }
  }
  return { file, line };
}

export function fixPromptOf(answer) {
  const t = String(answer ?? "");
  const at = t.search(/fix prompt/i);
  if (at < 0) return null;
  const fence = String.fromCharCode(96).repeat(3);
  const start = t.indexOf(fence, at);
  if (start < 0) return null;
  const body = t.indexOf(NL, start);
  const end = t.indexOf(fence, body + 1);
  return body > 0 && end > body ? t.slice(body + 1, end).trim() || null : null;
}

// ---------- Cheap-first (the author's brief, 2026-11-17): Haiku answers; a free check decides if Sonnet must ----------

/** Several outputs' evidence as one. */
export function mergeEvidence(list) {
  const lines = {};
  for (const ev of list) for (const [f, ns] of Object.entries(ev.lines)) lines[f] = [...(lines[f] ?? []), ...ns];
  const union = (k) => [...new Set(list.flatMap((ev) => ev[k]))];
  return { lines, testFiles: union("testFiles"), failed: list.some((ev) => ev.failed), failFiles: union("failFiles") };
}

/** The lines one of Vergil's outputs points at: changed lines, the places failures point to, the symptom search's lines. */
export function parseEvidence(text) {
  const lines = {};
  const add = (file, n) => (lines[file] ??= []).push(n);
  const testFiles = new Set();
  const failFiles = new Set();
  let current = null;
  for (const l of String(text).split(/\r?\n/)) {
    const changed = /^(\S.*?): (changed|new)$/.exec(l);
    const place = /^\d+\. (\S+?) line (\d+), where "[^"]+" fails/.exec(l);
    const placeFile = /^\d+\. (\S+?), where "[^"]+" fails/.exec(l);
    const symptom = /^\d+\. (\S+) \(matches: /.exec(l);
    const code = /^\s+(\d+) ([-+>]| ) /.exec(l);
    if (changed) current = { file: changed[1], kind: "changed" };
    else if (place) {
      add(place[1], Number(place[2]));
      failFiles.add(place[1]);
      current = null;
    } else if (placeFile) {
      failFiles.add(placeFile[1]);
      current = null;
    } else if (symptom) current = { file: symptom[1], kind: "symptom" };
    else if (/^\s+This test checks code in: /.test(l)) {
      for (const f of l.replace(/^\s+This test checks code in: /, "").replace(/ \(.*$/, "").split(", ")) {
        testFiles.add(f.trim());
        failFiles.add(f.trim());
      }
    } else if (code && current) {
      // Changed lines count by their mark; a symptom match counts as shown.
      if (current.kind === "symptom" || code[2] === "+" || code[2] === "-") add(current.file, Number(code[1]));
    } else if (!l.trim()) current = current?.kind === "changed" ? null : current;
  }
  return { lines, testFiles: [...testFiles], failed: /: FAILED/.test(text), failFiles: [...failFiles] };
}

/** "Where:" in a /vergil:find answer: [{ file, line }]. */
function namedPlaces(text, files = []) {
  const t = String(text ?? "");
  const at = t.search(/\*\*Where:?\*\*|^Where:/im);
  // Bold and back quotes don't change what's named: "**src/a.ts**, line 12" is src/a.ts line 12.
  const where = (at >= 0 ? t.slice(at, at + 400) : t.slice(0, 600)).replace(/[*`]/g, "");
  const found = [...where.matchAll(/([\w@.()[\]\/-]+\.[a-z]{1,4})(?::|,? lines? |\s+\(lines? |\s+around line |\s+—\s+line |#L)(\d+)/gi)];
  return found.map((m) => {
    const file = m[1].replace(/^\.\//, "");
    // A bare file name ("cookie.js:42") is the evidence file with that name, when there's exactly one.
    const same = file.includes("/") ? [] : files.filter((f) => f.split("/").at(-1) === file);
    return { file: same.length === 1 ? same[0] : file, line: Number(m[2]) };
  });
}

/** Words with which an answer says it isn't sure where the problem is. */
const UNSURE = /\b(not sure|unsure|can'?t (tell|say|pin)|couldn'?t (find|pin|tell)|no line[^.\n]*(is|has been|was) (proven|confirmed)|don'?t know where|not certain)\b/i;

/**
 * The free check on a cheap model's /vergil:find answer: { pass, why }. It passes when the answer names a file and
 * line within LINE_SLACK of a line Vergil's free steps pointed at, and, if the tests failed, in a file they point
 * to. It fails when the answer has no fix prompt, names no file and line, or says it isn't sure.
 */
export function checkAnswer(text, ev) {
  if (!fixPromptOf(text)) return { pass: false, why: "no fix prompt" };
  if (UNSURE.test(String(text))) return { pass: false, why: "it says it isn't sure" };
  const named = namedPlaces(text, Object.keys(ev.lines));
  if (!named.length) return { pass: false, why: "it names no file and line" };
  const isNear = (p) => (ev.lines[p.file] ?? []).some((n) => Math.abs(n - p.line) <= LINE_SLACK);
  const fitsTests = (p) => !ev.failed || !ev.failFiles.length || ev.failFiles.includes(p.file);
  const good = named.find((p) => isNear(p) && fitsTests(p));
  if (good) return { pass: true, why: `${good.file}:${good.line} is among the lines Vergil pointed at` };
  const near = named.find(isNear);
  if (near) return { pass: false, why: `${near.file} isn't where the failing tests point` };
  return { pass: false, why: `${named[0].file}:${named[0].line} isn't among the lines Vergil pointed at` };
}

/** The prompt for a case: /vergil:find with the user's sentence, or the plain baseline with the same knowledge. */
export function promptFor(c, plain) {
  if (plain) return `Find and fix the bug.${c.symptom ? ` ${c.symptom}` : c.test ? " A test is failing." : ""}`;
  return `/vergil:find${c.symptom ? ` ${c.symptom}` : ""}`;
}
