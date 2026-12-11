// Every sample app must score exactly its answer key: nothing missed, no false alarms.
// Runs on every push in CI, so the checker's accuracy is scored for free.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { tmpdir } from "node:os";
import { listSamples, answerKey, fillFakes, materialize, cleanup, gitIn, FIXTURES } from "./helpers/sample.mjs";
import { compare, scoreSample } from "./score.mjs";
import { secretOnLine } from "../plugins/vergil/scripts/rules/01-secret-in-code.mjs";

test("there are five samples, A to E", () => {
  assert.deepEqual(listSamples(), ["clean-studio", "club-noticeboard", "craft-shop", "recipe-helper", "salon-bookings"]);
});

for (const name of listSamples()) {
  test(`sample ${name} matches its answer key exactly`, async () => {
    const s = await scoreSample(name);
    const show = (list) => list.map((f) => `check ${f.check} ${f.file}:${f.line}`).join("; ");
    assert.deepEqual(s.failed, [], "a check crashed");
    assert.equal(s.missed.length, 0, `missed: ${show(s.missed)}`);
    assert.equal(s.falseAlarms.length, 0, `false alarms: ${show(s.falseAlarms)}`);
  });

  test(`sample ${name}: answer key is well formed`, () => {
    const key = answerKey(name);
    assert.equal(key.sample, name);
    for (const f of key.findings) {
      assert.ok(Number.isInteger(f.check) && f.check >= 1 && f.check <= 13, `bad check number in ${JSON.stringify(f)}`);
      assert.ok(typeof f.file === "string" && Number.isInteger(f.line) && f.line >= 1, `bad place in ${JSON.stringify(f)}`);
      assert.ok(f.note, `every entry says what was planted: ${JSON.stringify(f)}`);
      assert.ok(f.history === undefined || f.history === true, `"history" is true or left out: ${JSON.stringify(f)}`);
    }
  });
}

test("sample E (clean-studio) has no planted problems at all", () => {
  assert.deepEqual(answerKey("clean-studio").findings, []);
});

test("the committed samples hold no real-looking keys, only placeholders", () => {
  // The raw fixtures (placeholders not filled in), .env files included, line by line: nothing may be found.
  // This stops a real key pasted into a sample from reaching a repo that will be public.
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  const hits = [];
  for (const file of walk(FIXTURES)) {
    const path = relative(FIXTURES, file).split(sep).join("/");
    readFileSync(file, "utf8").split(/\r?\n/).forEach((line, i) => {
      if (secretOnLine(line, { path, context: "authDomain" })) hits.push(`${path}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, []);
});

test("samples keep no real .gitignore (it would hide their files from this repo's git)", () => {
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [e.name]));
  assert.ok(!walk(FIXTURES).includes(".gitignore"), "store it as _gitignore");
});

test("a copied sample gets its .gitignore back", () => {
  const dir = materialize("craft-shop");
  try {
    assert.match(readFileSync(join(dir, ".gitignore"), "utf8"), /\.env\*\.local/);
    assert.ok(!existsSync(join(dir, "_gitignore")));
  } finally {
    cleanup(dir);
  }
});

test("cleanup refuses anything that isn't a sample folder in the temp folder", () => {
  const base = realpathSync(tmpdir());
  assert.throws(() => cleanup(join(base, "vergil-sample-x", "..", "..", "Users")), /refusing/);
  assert.throws(() => cleanup(join(base, "vergil-sample-x", "inner")), /refusing/);
  assert.throws(() => cleanup(FIXTURES), /refusing/);
});

test("every placeholder in the samples names a known fake key", () => {
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  for (const file of walk(FIXTURES)) fillFakes(readFileSync(file, "utf8")); // throws on an unknown name
  assert.throws(() => fillFakes("{{FAKE:no_such_key}}"), /unknown fake key/);
});

test("scoring: counts found, missed and false alarms, ignoring checks not built yet", () => {
  const expected = {
    findings: [
      { check: 1, file: "a.ts", line: 3 },
      { check: 1, file: "b.ts", line: 1 },
      { check: 9, file: "c.ts", line: 5 },
    ],
  };
  const result = {
    checks: [1],
    findings: [
      { check: 1, file: "a.ts", line: 3 },
      { check: 1, file: "z.ts", line: 7 },
    ],
  };
  const s = compare(expected, result);
  assert.equal(s.found.length, 1);
  assert.deepEqual(s.missed.map((f) => f.file), ["b.ts"]);
  assert.deepEqual(s.falseAlarms.map((f) => f.file), ["z.ts"]);
});

test("samples A, B and E are git repos; C and D aren't", () => {
  for (const [name, commits] of [["salon-bookings", 1], ["craft-shop", 2], ["clean-studio", 1], ["recipe-helper", 0], ["club-noticeboard", 0]]) {
    const dir = materialize(name);
    try {
      assert.equal(existsSync(join(dir, ".git")), commits > 0, name);
      if (commits) assert.equal(gitIn(dir, ["rev-list", "--count", "HEAD"]).trim(), String(commits), name);
    } finally {
      cleanup(dir);
    }
  }
});

test("sample B: the seed script with the old key is gone now, but in the first commit", () => {
  const dir = materialize("craft-shop");
  try {
    assert.ok(!existsSync(join(dir, "scripts", "seed-products.ts")));
    assert.match(gitIn(dir, ["show", "HEAD~1:scripts/seed-products.ts"]), /new Stripe\("sk_live_/);
    assert.equal(gitIn(dir, ["status", "--porcelain"]), "", "the app as it is now is committed");
  } finally {
    cleanup(dir);
  }
});

test("sample A saves its .env in git; sample E keeps .env.local out of git", () => {
  const a = materialize("salon-bookings");
  const e = materialize("clean-studio");
  try {
    assert.match(gitIn(a, ["ls-files"]), /^\.env$/m);
    assert.doesNotMatch(gitIn(e, ["ls-files"]), /^\.env\.local$/m);
    assert.match(gitIn(e, ["ls-files"]), /^\.env\.example$/m);
  } finally {
    cleanup(a);
    cleanup(e);
  }
});
