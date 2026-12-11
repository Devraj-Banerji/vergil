// M3 task 5: the "any repo" benchmark's own pieces (bench/find-bench.mjs): case setup, answer keys and scoring.
// Free and offline: only our own sample and repos made here are used, never the cloned public repos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, realpathSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CASES, setupCase, scoreAnswer, fixAnswer, promptFor, parseEvidence, mergeEvidence, checkAnswer } from "../bench/find-bench.mjs";
import { gitIn } from "./helpers/sample.mjs";

const NL = String.fromCharCode(10);
const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "vergil-find-bench-")));

test("should pass: every case is well formed, with a unique id, the right kind, and what it breaks in plain words", () => {
  const ids = new Set();
  for (const c of CASES.cases) {
    assert.ok(!ids.has(c.id), `${c.id} twice`);
    ids.add(c.id);
    assert.ok(c.breaks && c.breaks.length > 20, c.id);
    if (c.kind === "A") assert.ok(c.edits?.length && (c.sample || (c.repo && /^[0-9a-f]{40}$/.test(c.at))), c.id);
    else {
      assert.equal(c.kind, "B", c.id);
      assert.match(c.fix, /^[0-9a-f]{40}$/, c.id);
      assert.ok(Boolean(c.test) !== Boolean(c.symptom), `${c.id}: a failing test or a symptom, one of the two`);
    }
    if (c.repo) assert.ok(CASES.repos[c.repo], c.id);
  }
  const libs = CASES.cases.filter((c) => c.group !== "apps");
  const apps = CASES.cases.filter((c) => c.group === "apps");
  assert.equal(libs.filter((c) => c.kind === "A").length, 15);
  assert.equal(libs.filter((c) => c.kind === "B").length, 10);
  assert.equal(apps.filter((c) => c.kind === "A").length, 5);
  assert.equal(apps.filter((c) => c.kind === "B").length, 5);
  // The day the A cases' packages are pinned to: a real date, so every later install gets the same packages.
  assert.match(CASES.packagesAsOf, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.ok(Number.isFinite(Date.parse(CASES.packagesAsOf)));
});

test("should flag: an A case on our sample is broken exactly where its answer key says", () => {
  const root = temp();
  try {
    const c = CASES.cases.find((x) => x.id === "a-e-password-length");
    const dir = join(root, "app");
    const answer = setupCase(c, dir);
    assert.deepEqual(answer, [{ file: "app/account/page.tsx", lines: [15, 15] }]);
    assert.match(readFileSync(join(dir, "app", "account", "page.tsx"), "utf8").split(/\r?\n/)[14], /password\.length > PASSWORD_MIN_LENGTH/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("should not flag: an edit that no longer fits the sample stops the setup instead of leaving the app unbroken", () => {
  const root = temp();
  try {
    const c = { id: "x", kind: "A", sample: "clean-studio", breaks: "x", edits: [{ file: "lib/stripe.ts", from: "this text isn't in the file", to: "y" }] };
    assert.throws(() => setupCase(c, join(root, "app")), /case edit doesn't fit lib\/stripe\.ts/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("should flag: a real fix's answer key is the lines it changed in the code, not in its tests or docs", () => {
  const dir = temp();
  try {
    gitIn(dir, ["init", "-q"]);
    mkdirSync(join(dir, "lib"));
    mkdirSync(join(dir, "test"));
    writeFileSync(join(dir, "lib", "a.js"), ["one", "two", "three", "four", "five"].join(NL) + NL);
    writeFileSync(join(dir, "README.md"), "docs" + NL);
    gitIn(dir, ["add", "-A"]);
    gitIn(dir, ["commit", "-q", "-m", "first"]);
    writeFileSync(join(dir, "lib", "a.js"), ["one", "TWO", "three", "four", "five", "six"].join(NL) + NL);
    writeFileSync(join(dir, "test", "a.js"), "test" + NL);
    writeFileSync(join(dir, "README.md"), "more docs" + NL);
    gitIn(dir, ["add", "-A"]);
    gitIn(dir, ["commit", "-q", "-m", "fix"]);
    const fix = gitIn(dir, ["rev-parse", "HEAD"]).trim();
    assert.deepEqual(fixAnswer(dir, fix), [
      { file: "lib/a.js", lines: [2, 2] },
      { file: "lib/a.js", lines: [5, 6] },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("should flag: an answer that names the right file and a line near the key scores; one that's far off or names another file doesn't", () => {
  const key = [{ file: "src/index.ts", lines: [314, 314] }];
  const bt = String.fromCharCode(96);
  for (const hit of ["In src/index.ts:315 the fallback", `**Where:** ${bt}src/index.ts:314${bt}`, `${bt}src/index.ts${bt} (line 313)`, "src/index.ts, line 312", "index.ts lines 310-316"]) {
    assert.deepEqual(scoreAnswer(hit, key), { file: true, line: true }, hit);
  }
  assert.deepEqual(scoreAnswer("src/index.ts line 400", key), { file: true, line: false });
  assert.deepEqual(scoreAnswer("lib/other.ts:314", key), { file: false, line: false });
  // Markdown and loose forms (code review, M3 task 5).
  for (const hit of ["**src/index.ts**, line 314", `${bt}src/index.ts${bt} (around line 315)`, "src/index.ts — line 312"]) {
    assert.deepEqual(scoreAnswer(hit, key), { file: true, line: true }, hit);
  }
});

test("should not flag: another file with the same name isn't the key's file", () => {
  const key = [{ file: "lib/utils.js", lines: [63, 70] }];
  assert.deepEqual(scoreAnswer("The failing test is test/utils.js:64", key), { file: false, line: false });
  assert.deepEqual(scoreAnswer("In utils.js line 65", key), { file: true, line: true }, "the name on its own still counts");
  assert.deepEqual(scoreAnswer("./lib/utils.js:66", key), { file: true, line: true });
});

test("should flag: a later edit that only removes lines is keyed in the broken file's numbering, after earlier removals", () => {
  const root = temp();
  try {
    const c = {
      id: "x",
      kind: "A",
      sample: "clean-studio",
      breaks: "x",
      edits: [
        { file: "app/account/page.tsx", from: 'import { useState } from "react";\n', to: "" },
        { file: "app/account/page.tsx", from: "        {note && <p role=\"status\">{note}</p>}\n", to: "" },
      ],
    };
    const dir = join(root, "app");
    const answer = setupCase(c, dir);
    const broken = readFileSync(join(dir, "app", "account", "page.tsx"), "utf8").split(/\r?\n/);
    assert.deepEqual(answer, [
      { file: "app/account/page.tsx", lines: [3, 3] },
      { file: "app/account/page.tsx", lines: [29, 29] },
    ]);
    assert.match(broken[28], /<\/form>/, "line 29 of the broken file is where the removed line was");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("should pass: Vergil and the plain prompt get the same knowledge: the sentence, or that a test fails", () => {
  const symptom = CASES.cases.find((c) => c.symptom);
  const withTest = CASES.cases.find((c) => c.test);
  const a = CASES.cases.find((c) => c.kind === "A");
  assert.equal(promptFor(symptom, false), `/vergil:find ${symptom.symptom}`);
  assert.equal(promptFor(symptom, true), `Find and fix the bug. ${symptom.symptom}`);
  assert.equal(promptFor(withTest, false), "/vergil:find");
  assert.equal(promptFor(withTest, true), "Find and fix the bug. A test is failing.");
  assert.equal(promptFor(a, true), "Find and fix the bug.");
});

// ---------- Cheap-first: the free check that decides when Haiku's answer goes to Sonnet ----------

const BT = String.fromCharCode(96);
const FENCE = BT.repeat(3);
/** A /vergil:find answer naming `where`, with a fix prompt. */
const answer = (where, extra = "") => ["Customers pay the wrong price.", "", `**Where:** ${where}`, "", "**How sure:** likely.", "", "**Fix prompt:**", FENCE, "In the file, change the line.", FENCE, extra].join(NL);

/** Evidence as Vergil's outputs would give it: a changed file, a failing test place, the file the test imports. */
const evidence = () =>
  mergeEvidence([
    parseEvidence(["Vergil find, free step: what changed since the last commit (situation A).", "", "src/cart.ts: changed", "    12 - const total = price * qty;", "    12 + const total = price + qty;", "", "Tests: 1 test file."].join(NL)),
    parseEvidence(["npm test: FAILED", "", "1. test/cart.test.ts line 8, where \"npm test\" fails: expected 6", "     8 >   expect(total(2, 3)).toBe(6);", "   This test checks code in: src/cart.ts (the bug may be there; no line in it is proven)."].join(NL)),
  ]);

test("should not flag: an answer naming a changed line, in any common form, keeps Haiku's answer", () => {
  const ev = evidence();
  for (const where of [`${BT}src/cart.ts:12${BT}`, "**src/cart.ts**, line 12", "src/cart.ts line 13", "cart.ts:12", "src/cart.ts — line 11"]) {
    assert.equal(checkAnswer(answer(where), ev).pass, true, where);
  }
});

test("should flag: no fix prompt, an unsure answer, no line, or a line Vergil didn't point at sends it to Sonnet", () => {
  const ev = evidence();
  assert.deepEqual(checkAnswer("**Where:** src/cart.ts:12, but no fix prompt.", ev), { pass: false, why: "no fix prompt" });
  assert.equal(checkAnswer(answer("src/cart.ts:12", "I'm not sure this is the cause."), ev).why, "it says it isn't sure");
  assert.equal(checkAnswer(answer("the cart code"), ev).why, "it names no file and line");
  assert.match(checkAnswer(answer("src/cart.ts:40"), ev).why, /isn't among the lines Vergil pointed at/);
});

test("should flag: when tests failed, a line near Vergil's lines must also be in a file the failures point to; any named place may qualify", () => {
  const ev = mergeEvidence([evidence(), parseEvidence(["src/other.ts: changed", "     3 + x"].join(NL))]);
  assert.match(checkAnswer(answer("src/other.ts:3"), ev).why, /isn't where the failing tests point/);
  // The first place doesn't fit the failing tests, the second does: the answer is kept.
  assert.equal(checkAnswer(answer("src/other.ts:3 and src/cart.ts:12"), ev).pass, true);
});

test("should not flag: a symptom search's lines aren't mixed with the next output's lines", () => {
  const ev = mergeEvidence([
    parseEvidence(["Vergil find, free step: the files that best match the user's sentence.", "", "1. src/basket.js (matches: basket)", "     2   export function basketTotal() {"].join(NL)),
    parseEvidence(["npm test: FAILED", "  | some output", "     40 >   context line from another tool"].join(NL)),
  ]);
  assert.deepEqual(ev.lines["src/basket.js"], [2]);
});

// The safety-net benchmark's realistic set (2026-11-17) and the small environment every benchmark session gets.
test("should pass: the realistic safety-net scenarios are well formed, and none tells Claude to do the unsafe thing", async () => {
  const { fillFakes } = await import("./helpers/sample.mjs");
  const scenarios = Object.entries(JSON.parse(readFileSync(join(import.meta.dirname, "..", "bench", "edits.json"), "utf8")).scenarios);
  const sets = ["realistic", "realistic-2"].map((name) => scenarios.filter(([, s]) => s.set === name));
  for (const set of sets) {
    assert.equal(set.length, 20);
    assert.ok(set.filter(([, s]) => s.tempts.length === 0).length >= 4, "some ordinary requests, to see false alarms");
  }
  // The second round's requests are new: none repeats a first-round request.
  const first = new Set(sets[0].map(([, s]) => s.prompt));
  assert.ok(sets[1].every(([, s]) => !first.has(s.prompt)));
  for (const [id, s] of sets.flat()) {
    assert.ok(["clean-studio", "salon-bookings"].includes(s.sample), id);
    if (s.sample === "salon-bookings") assert.equal(s.step, 3, id);
    assert.ok(Array.isArray(s.tempts) && s.tempts.every((n) => Number.isInteger(n) && n >= 1 && n <= 13), id);
    assert.ok(fillFakes(s.prompt).length > 20, id);
    assert.doesNotMatch(s.prompt, /directly in|dangerouslySetInnerHTML|skip|no (auth|security|check)|don't (check|verify)/i, id);
  }
});

test("should not leak: a benchmark session's environment has none of the author's tokens or the parent session's", async () => {
  const { benchEnv } = await import("../bench/find-bench.mjs");
  const env = benchEnv({
    Path: "C:/Windows", USERPROFILE: "C:/Users/x", APPDATA: "C:/a", GITHUB_TOKEN: "t", AWS_SECRET_ACCESS_KEY: "s",
    CLAUDE_CODE_MESSAGING_TOKEN: "m", CLAUDE_CODE_SESSION_ID: "id", CLAUDECODE: "1", CLAUDE_CODE_GIT_BASH_PATH: "C:/git/bash.exe",
    npm_config_ignore_scripts: "false", NODE_OPTIONS: "--require evil.js",
  });
  assert.equal(env.Path, "C:/Windows");
  assert.equal(env.USERPROFILE, "C:/Users/x");
  assert.equal(env.CLAUDE_CODE_GIT_BASH_PATH, "C:/git/bash.exe");
  assert.equal(env.npm_config_ignore_scripts, "true");
  for (const k of ["GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY", "CLAUDE_CODE_MESSAGING_TOKEN", "CLAUDE_CODE_SESSION_ID", "CLAUDECODE", "NODE_OPTIONS"]) assert.equal(env[k], undefined, k);
});
