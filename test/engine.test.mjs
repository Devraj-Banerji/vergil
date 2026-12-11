// The engine: reading files safely, masking, the command's output and exit codes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, realpathSync, cpSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readProject, isEnvFile, isExampleFile, MAX_LINE } from "../plugins/vergil/scripts/lib/files.mjs";
import { mask, finding, sortFindings } from "../plugins/vergil/scripts/lib/findings.mjs";
import { runChecks } from "../plugins/vergil/scripts/lib/engine.mjs";
import { FAKES } from "./helpers/sample.mjs";
import { formatText } from "../plugins/vergil/scripts/vergil.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(root, "plugins/vergil/scripts/vergil.mjs");

function tempProject(files) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "vergil-engine-")));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

const run = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });

test("reads text files and skips packages, build output, binaries and lock files", async () => {
  const dir = tempProject({
    "src/a.ts": "one\ntwo",
    "node_modules/pkg/index.js": "x",
    ".next/server.js": "x",
    "dist/app.js": "x",
    "logo.png": "x",
    "data.bin": "ab\u0000cd",
    "package-lock.json": "{}",
  });
  try {
    const p = await readProject(dir);
    assert.deepEqual(p.files.map((f) => f.path), ["src/a.ts"]);
    assert.deepEqual(p.files[0].lines, ["one", "two"]);
    assert.ok(p.paths.includes("package-lock.json"), "lock files are listed even though not read");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("never follows a shortcut (symlink or junction) out of the project", async () => {
  const outside = tempProject({ "secret.ts": `const k = "${FAKES.stripe_live()}";` });
  const dir = tempProject({ "src/a.ts": "ok" });
  try {
    symlinkSync(outside, join(dir, "linked-folder"), "junction");
    try {
      symlinkSync(join(outside, "secret.ts"), join(dir, "linked-file.ts"), "file");
    } catch {
      // file symlinks need extra rights on Windows; the folder link is the important case
    }
    const p = await readProject(dir);
    assert.deepEqual(p.files.map((f) => f.path), ["src/a.ts"]);
    assert.equal((await runChecks(dir)).findings.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("skips build folders at any depth, and names them in the notes", async () => {
  const dir = tempProject({ "src/a.ts": "ok", "scripts/build/secret.ts": "x", "dist/app.js": "x" });
  try {
    const p = await readProject(dir);
    assert.deepEqual(p.files.map((f) => f.path), ["src/a.ts"]);
    assert.match(p.notes.join(" "), /weren't checked: dist\/, scripts\/build\//);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("command: still runs when started through a shortcut to the plugin", () => {
  // The shortcut points at a temporary copy of the scripts, never at the real ones, so cleaning up can't
  // touch this repo.
  const linkParent = realpathSync(mkdtempSync(join(tmpdir(), "vergil-link-")));
  const copy = join(linkParent, "copy");
  cpSync(join(root, "plugins/vergil/scripts"), copy, { recursive: true });
  const dir = tempProject({ "lib/stripe.ts": `new Stripe("${FAKES.stripe_live()}")` });
  try {
    symlinkSync(copy, join(linkParent, "shortcut"), "junction");
    const out = spawnSync(process.execPath, [join(linkParent, "shortcut", "vergil.mjs"), "check", dir], { encoding: "utf8" });
    assert.equal(out.status, 1, "a shortcut must not make the checker silently report nothing");
    assert.match(out.stdout, /found 1 problem/);
  } finally {
    rmSync(linkParent, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("skips files over 1 MB, and says so", async () => {
  const dir = tempProject({ "big.js": "a".repeat(1024 * 1024 + 1), "small.js": "b" });
  try {
    const p = await readProject(dir);
    assert.deepEqual(p.files.map((f) => f.path), ["small.js"]);
    assert.match(p.notes.join(" "), /over 1 MB/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// How long the checks take on such a line is timed in speed.mjs, which runs on its own.
test("cuts very long lines, so a crafted file can't make a pattern run for long", async () => {
  const dir = tempProject({ "min.js": "password".repeat(5000) });
  try {
    const p = await readProject(dir);
    assert.equal(p.files[0].lines[0].length, MAX_LINE);
    await runChecks(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tells .env files from example files", () => {
  for (const p of [".env", ".env.local", "apps/web/.env.production"]) assert.ok(isEnvFile(p), p);
  for (const p of [".env.example", ".env.sample", ".env.template", "src/env.ts", "envelope.ts"]) assert.ok(!isEnvFile(p), p);
  for (const p of [".env.example", "config.example.json", "settings-sample.yml"]) assert.ok(isExampleFile(p), p);
  for (const p of ["sample.ts", "examples.ts", "src/default.ts"]) assert.ok(!isExampleFile(p), p);
});

test("mask shows at most 8 characters and at most a quarter of the secret", () => {
  assert.equal(mask("sk_live_" + "ABCDEFGHIJKLMNOPQRSTUVWX"), "sk_live_…");
  assert.equal(mask("hunter2!"), "hu…");
  assert.equal(mask("abc"), "…");
});

test("a finding needs a check number and a known confidence", () => {
  assert.throws(() => finding({ file: "a", line: 1, confidence: "sure", what: "x" }));
  assert.throws(() => finding({ check: 1, file: "a", line: 1, confidence: "maybe", what: "x" }));
});

test("findings are sorted by file and line, and repeats dropped", () => {
  const f = (file, line) => finding({ check: 1, file, line, confidence: "sure", what: "x" });
  const out = sortFindings([f("b.ts", 1), f("a.ts", 9), f("a.ts", 2), f("a.ts", 2)]);
  assert.deepEqual(out.map((x) => `${x.file}:${x.line}`), ["a.ts:2", "a.ts:9", "b.ts:1"]);
});

test("a check that crashes is reported, not hidden", async () => {
  const dir = tempProject({ "a.ts": "x" });
  try {
    const boom = { check: 99, run: () => { throw new Error("boom"); } };
    const result = await runChecks(dir, { rules: [boom] });
    assert.deepEqual(result.failed, [99]);
    assert.match(result.notes.join(" "), /Check 99 couldn't run \(boom\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("command: exit 0 and a clear sentence when nothing is found", () => {
  const dir = tempProject({ "src/a.ts": "export const x = 1;" });
  try {
    const out = run(["check", dir]);
    assert.equal(out.status, 0);
    assert.match(out.stdout, /found no problems/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("command: exit 1, masked key and plain words when something is found", () => {
  const key = FAKES.stripe_live();
  const dir = tempProject({ "lib/stripe.ts": `\nexport const stripe = new Stripe("${key}");` });
  try {
    const out = run(["check", dir]);
    assert.equal(out.status, 1);
    assert.match(out.stdout, /A secret key is written in your code \(sure, code [0-9a-f]{6}\)/);
    assert.match(out.stdout, /`lib\/stripe\.ts`, line 2: Stripe secret key, starts with sk_live_…/);
    assert.ok(!out.stdout.includes(key), "the whole key must never be printed");

    const json = JSON.parse(run(["check", dir, "--json"]).stdout);
    assert.deepEqual(json.findings.map((f) => [f.check, f.file, f.line, f.confidence]), [[1, "lib/stripe.ts", 2, "sure"]]);
    assert.ok(!JSON.stringify(json).includes(key));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("command: exit 2 for a folder that doesn't exist or an unknown command", () => {
  assert.equal(run(["check", join(tmpdir(), "vergil-no-such-folder-x7")]).status, 2);
  assert.equal(run(["explode"]).status, 2);
});

test("report: a problem in an old commit names the commit and says to replace the key", () => {
  const result = {
    files: 3,
    checks: [1, 2, 3],
    notes: [],
    findings: [finding({ check: 1, file: "scripts/seed.ts", line: 4, confidence: "sure", what: "Stripe secret key", evidence: "sk_live_…", commit: "1a2b3c4" })],
  };
  const text = formatText(result);
  assert.match(text, /`scripts\/seed\.ts`, line 4, in old commit 1a2b3c4: Stripe secret key, starts with sk_live_…/);
  assert.match(text, /replace it at the provider/);
});

test("findings: the files as they are now come before old commits", () => {
  const now = finding({ check: 1, file: "z.ts", line: 9, confidence: "sure", what: "k" });
  const old = finding({ check: 1, file: "a.ts", line: 1, confidence: "sure", what: "k", commit: "1a2b3c4" });
  assert.deepEqual(sortFindings([old, now]), [now, old]);
});

test("findings keep only their known fields, so a raw secret can't slip into the report", () => {
  const f = finding({ check: 1, file: "a.ts", line: 1, confidence: "sure", what: "k", evidence: "sk_…", value: "the-whole-secret" });
  assert.deepEqual(Object.keys(f).sort(), ["check", "confidence", "evidence", "file", "line", "what"]);
});
