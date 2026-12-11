// M7, part C: the large-repo benchmark's cases (bench/m7/cases.json) turned into copies a session can work in.
// Public repos are cloned into ~/vergil-bench/m7/repos/ and never committed here; only our own words and short
// search-and-replace snippets are in cases.json. Nothing of a repo runs here: git and file edits only.
//
// Each case has one pristine snapshot, ~/vergil-bench/m7/snap/<case>/: a fresh git repo with ONE commit holding the
// code as it was (just before the real fix, for a real bug), so no session can find the fix in the history. A planted
// bug is committed in that same commit, so no setup gets a "what just changed" hint. Each session gets its own local
// clone of the snapshot (fast: git shares the saved objects), which is thrown away once scored.
//
//   node bench/m7/setup.mjs snap [case,case]   make the snapshots (free; reads git objects, fetching any missing ones)
//   node bench/m7/setup.mjs split               the tuning / held-out split, by the fixed seed
//   node bench/m7/setup.mjs keys                print each case's answer key and the snapshot's size in lines
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { diffLines } from "../lib/diff.mjs";
import { fixAnswer } from "../find-bench.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
/**
 * Which benchmark: M7 (the default) or M8, its re-run on new apps (VERGIL_BENCH=m8). The same code runs both; M8's
 * cases and split live in bench/m8/, its copies in ~/vergil-bench/m8/.
 */
export const BENCH = process.env.VERGIL_BENCH === "m8" ? "m8" : "m7";
export const BENCH_DIR = join(HERE, "..", BENCH);
export const M7 = join(homedir(), "vergil-bench", BENCH);
// Partial clones (history without file contents); a snapshot's files are fetched in one batch (see exportTree).
export const REPOS = join(M7, "repos");
export const SNAPS = join(M7, "snap");
/** A made-up key of the right shape, always the same. The committed cases hold a placeholder, so no scanner mistakes it for a real one. */
const fakeKey = (prefix, length) => prefix + createHash("sha512").update(prefix).digest("hex").repeat(2).slice(0, length);
export const CASES = JSON.parse(
  readFileSync(join(BENCH_DIR, "cases.json"), "utf8")
    .replace("<<FAKE_ANTHROPIC_KEY>>", fakeKey("sk-ant-" + "api03-", 95))
    .replace("<<FAKE_OPENAI_KEY>>", fakeKey("sk-" + "proj-", 120)),
);
const NL = String.fromCharCode(10);
/** git with the repo's own program-running settings off, and no user or system settings. */
const SAFE = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.longpaths=true", "-c", "core.autocrlf=false", "-c", "core.symlinks=false", "-c", "commit.gpgsign=false"];
const GIT_ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(tmpdir(), "vergil-m7-no-gitconfig"), GIT_TERMINAL_PROMPT: "0" };
export const git = (cwd, args, extra = {}) => execFileSync("git", [...SAFE, ...args], { cwd, env: { ...GIT_ENV, ...extra.env }, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: 600_000, ...extra.opts });

/** The case with this id, or an error naming the ids. */
export function caseOf(id) {
  const c = CASES.cases.find((x) => x.id === id);
  if (!c) throw new Error(`no case "${id}". Cases: ${CASES.cases.map((x) => x.id).join(", ")}`);
  return c;
}

/** The commit a case's code is taken from: the one before the fix (real bugs), or the repo's base commit. */
export const commitOf = (c) => (c.kind === "real" ? `${c.fix}^` : CASES.repos[c.repo].base);

/**
 * Writes the files of `commit` from the repo `src` into the folder `dir`, without git's history. A worktree checkout
 * fetches a partial clone's missing files in one batch (6 s), where a path checkout fetched them one by one (15 min);
 * the worktree's link back to `src` is then removed, so `dir` holds only the files.
 */
function exportTree(src, commit, dir) {
  mkdirSync(dirname(dir), { recursive: true });
  git(src, ["worktree", "add", "-q", "--detach", dir, commit]);
  rmSync(join(dir, ".git"), { force: true });
  git(src, ["worktree", "prune"]);
}

/** A planted bug's edits ({ file, from, to }), applied in `dir`; returns the answer key in the new file's numbering. */
export function applyEdits(dir, edits) {
  const answer = [];
  const byFile = new Map();
  for (const e of edits) byFile.set(e.file, [...(byFile.get(e.file) ?? []), e]);
  for (const [file, list] of byFile) {
    const path = join(dir, ...file.split("/"));
    const before = existsSync(path) ? readFileSync(path, "utf8") : "";
    let after = before;
    for (const e of list) {
      if (e.from === "" && before === "") after = e.to; // a new file
      else if (!after.includes(e.from)) throw new Error(`edit doesn't fit ${file}: ${e.from.slice(0, 80)}`);
      else after = after.replace(e.from, () => e.to);
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, after);
    const split = (t) => t.split(/\r?\n/);
    let shift = 0;
    for (const h of diffLines(split(before), split(after), 0)) {
      const added = h.lines.filter((l) => l.mark === "+").map((l) => l.n);
      const removed = h.lines.filter((l) => l.mark === "-");
      const at = added.length ? added : [Math.max(1, removed[0].n + shift)];
      answer.push({ file, lines: [Math.min(...at), Math.max(...at)] });
      shift += added.length - removed.length;
    }
  }
  return answer;
}

/** Makes (or remakes) one case's pristine snapshot; returns its answer key ([] for a clean control). */
export function makeSnapshot(c) {
  const src = join(REPOS, CASES.repos[c.repo].dir);
  if (!existsSync(join(src, ".git"))) throw new Error(`${c.repo} isn't cloned in ${REPOS}`);
  const dir = join(SNAPS, c.id);
  rmSync(dir, { recursive: true, force: true });
  // A clean control with a date: the last commit on the base's main line before that day.
  const commit = c.at
    ? git(src, ["rev-list", "-1", "--first-parent", `--before=${c.at}T00:00:00Z`, CASES.repos[c.repo].base]).trim()
    : git(src, ["rev-parse", commitOf(c)]).trim();
  exportTree(src, commit, dir);
  // A repo's own Claude Code settings and skills (.claude/, .mcp.json) could start its code inside a benchmark
  // session (hooks, MCP servers), so they're left out of the copy. CLAUDE.md and AGENTS.md stay: a real user gets them.
  for (const own of [".claude", ".mcp.json"]) rmSync(join(dir, own), { recursive: true, force: true });
  let answer = [];
  // A real fix's key: what it changed in code files that exist in the copy (not translations or other data, and not
  // files the fix created, which nobody could name).
  if (c.kind === "real") answer = fixAnswer(src, c.fix).filter((a) => /\.(m?[jt]sx?|c[jt]s)$/.test(a.file) && existsSync(join(dir, ...a.file.split("/"))) && (!c.keyFiles || c.keyFiles.includes(a.file)));
  if (c.kind === "planted") answer = applyEdits(dir, c.edits);
  // One commit, dated like the code it holds, by a neutral author: nothing in it points at the case.
  const when = git(src, ["log", "-1", "--format=%cI", commit]).trim();
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["add", "-A"]);
  git(dir, ["-c", "user.name=dev", "-c", "user.email=dev@example.com", "commit", "-q", "-m", "Current code"], { env: { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } });
  writeFileSync(join(M7, "keys", `${c.id}.json`), JSON.stringify({ id: c.id, commit, answer }, null, 2));
  return answer;
}

/** The answer key saved when the snapshot was made. */
export function keyOf(id) {
  return JSON.parse(readFileSync(join(M7, "keys", `${id}.json`), "utf8")).answer;
}

/** A fresh copy of a case's snapshot for one session, at `dir` (a local clone: files are written, objects shared). */
export function sessionCopy(c, dir) {
  if (!existsSync(join(SNAPS, c.id, ".git"))) throw new Error(`no snapshot for ${c.id}: run setup.mjs snap first`);
  mkdirSync(dirname(dir), { recursive: true });
  git(dirname(dir), ["clone", "-q", "--no-hardlinks", join(SNAPS, c.id), dir]);
  // The clone points back at the snapshot as "origin"; a session has no use for that, and it would name the case.
  git(dir, ["remote", "remove", "origin"]);
  return dir;
}

/** Lines of JS/TS code in a folder (outside node_modules and build folders), for the "50k to 500k lines" bar. */
export function codeLines(dir) {
  let n = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isSymbolicLink()) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (!/^(node_modules|\.git|dist|build|\.next|coverage)$/.test(e.name)) stack.push(p);
      } else if (/\.(m?[jt]sx?|c[jt]s)$/.test(e.name) && statSync(p).size < 2_000_000) {
        n += readFileSync(p, "utf8").split(NL).length;
      }
    }
  }
  return n;
}

/**
 * The split, by the fixed seed in cases.json: within each kind, cases are ordered by repo and a hash of the seed and
 * their id, and every third one (the 1st, 4th, 7th…) is a tuning case; the rest are held out.
 */
export function split() {
  const order = (id) => createHash("sha256").update(`${CASES.seed}|${id}`).digest("hex");
  // Within each kind, ordered by repo and then by the seeded hash, so every third case spreads across the repos. (A
  // first version split within each kind *and* repo, which put every group of one case into tuning: 5 of 8 clean
  // controls. Fixed before any run.)
  const out = {};
  for (const kind of ["real", "planted", "clean"]) {
    const list = CASES.cases.filter((c) => c.kind === kind);
    list.sort((a, b) => (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : order(a.id) < order(b.id) ? -1 : 1));
    list.forEach((c, i) => (out[c.id] = i % 3 === 0 ? "tuning" : "heldout"));
  }
  return out;
}

function main([cmd, list]) {
  mkdirSync(join(M7, "keys"), { recursive: true });
  const pick = list ? list.split(",").map(caseOf) : CASES.cases;
  if (cmd === "snap") {
    for (const c of pick) {
      try {
        const answer = makeSnapshot(c);
        console.log(`${c.id}: ${answer.map((a) => `${a.file}:${a.lines.join("-")}`).join(", ") || "(clean control)"}`);
      } catch (err) {
        console.log(`${c.id}: COULDN'T: ${String(err.message).slice(0, 300)}`);
      }
    }
  } else if (cmd === "split") {
    const s = split();
    for (const kind of ["real", "planted", "clean"]) {
      const ids = CASES.cases.filter((c) => c.kind === kind).map((c) => c.id);
      console.log(`${kind}: ${ids.filter((id) => s[id] === "tuning").length} tuning, ${ids.filter((id) => s[id] === "heldout").length} held out`);
    }
    writeFileSync(join(BENCH_DIR, "split.json"), JSON.stringify(s, null, 2) + NL);
  } else if (cmd === "keys") {
    for (const c of pick) {
      const dir = join(SNAPS, c.id);
      if (!existsSync(dir)) continue;
      console.log(`${c.id} (${c.kind}, ${c.repo}): ${codeLines(dir)} lines; key ${keyOf(c.id).map((a) => `${a.file}:${a.lines.join("-")}`).join(", ") || "none"}`);
    }
  } else {
    console.log("Usage: node bench/m7/setup.mjs snap [case,case] | split | keys [case,case]");
    return 2;
  }
  return 0;
}

/** True when this file is the script being run. */
function isMain() {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}
if (isMain()) process.exitCode = main(process.argv.slice(2));
