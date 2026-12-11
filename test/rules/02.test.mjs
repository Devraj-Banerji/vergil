// Check 2: a .env file is saved to git, or isn't excluded. Should-flag and should-not-flag examples.
import { test } from "node:test";
import assert from "node:assert/strict";
import rule from "../../plugins/vergil/scripts/rules/02-env-in-git.mjs";
import { gitignoreReader, parseRule } from "../../plugins/vergil/scripts/lib/ignore.mjs";
import { FAKES } from "../helpers/sample.mjs";
import { project, fakeGit } from "../helpers/project.mjs";

const SECRET_ENV = `PORT=3000\nSTRIPE_SECRET_KEY=${FAKES.stripe_live()}\n`;
const PUBLIC_ENV = `VITE_SUPABASE_URL=https://abc.supabase.co\nVITE_SUPABASE_ANON_KEY=${FAKES.supabase_anon()}\n`;
const show = (out) => out.map((f) => [f.file, f.line, f.confidence, f.commit ?? null]);

test("should flag: a .env with a secret that is saved in git (sure, at the secret's line)", () => {
  const out = rule.run(project({ ".env": SECRET_ENV }, fakeGit({ tracked: [".env"] })));
  assert.deepEqual(show(out), [[".env", 2, "sure", null]]);
  assert.match(out[0].what, /^saved in git, and holds a Stripe secret key$/);
  assert.ok(!out[0].evidence.includes(FAKES.stripe_live()));
});

test("should flag: a .env with a secret that git doesn't exclude (sure)", () => {
  const out = rule.run(project({ ".env.local": SECRET_ENV }, fakeGit({ ignored: [] })));
  assert.deepEqual(show(out), [[".env.local", 2, "sure", null]]);
  assert.match(out[0].what, /^not excluded from git/);
});

test("should flag: no git, and the .gitignore doesn't list the .env (likely)", () => {
  const out = rule.run(project({ ".env": SECRET_ENV, ".gitignore": "node_modules\n*.local\n" }));
  assert.deepEqual(show(out), [[".env", 2, "likely", null]]);
});

test("should flag: a .env with a secret in an old commit, even though it's excluded now", () => {
  const git = fakeGit({ ignored: [".env"], commits: [{ id: "1a2b3c4", files: { ".env": SECRET_ENV } }, { id: "5d6e7f8", files: { ".gitignore": ".env\n" } }] });
  const out = rule.run(project({ ".env": SECRET_ENV, ".gitignore": ".env\n" }, git));
  assert.deepEqual(show(out), [[".env", 2, "sure", "1a2b3c4"]]);
  assert.match(out[0].what, /^saved in an old commit/);
});

test("should flag: a database password in a .env (not a provider key, still a secret)", () => {
  const out = rule.run(project({ ".env": "DATABASE_URL=postgres://app:Xk29LmQ7pZr4@db.example.com/shop\n" }, fakeGit({ tracked: [".env"] })));
  assert.equal(out.length, 1);
});

test("should not flag: a .env excluded by git", () => {
  assert.deepEqual(rule.run(project({ ".env.local": SECRET_ENV }, fakeGit({ ignored: [".env.local"] }))), []);
});

test("should not flag: a .env that holds only public settings, even saved in git (Lovable does this)", () => {
  assert.deepEqual(rule.run(project({ ".env": PUBLIC_ENV }, fakeGit({ tracked: [".env"] }))), []);
});

test("should not flag: .env.example with placeholders, saved in git", () => {
  const text = "STRIPE_SECRET_KEY=sk_live_your_key_here\nOPENAI_API_KEY=<your key>\nSESSION_SECRET=changeme\n";
  assert.deepEqual(rule.run(project({ ".env.example": text }, fakeGit({ tracked: [".env.example"] }))), []);
});

test("should not flag: placeholders in a real .env", () => {
  const text = "STRIPE_SECRET_KEY=\nOPENAI_API_KEY=your-key-here\n";
  assert.deepEqual(rule.run(project({ ".env": text }, fakeGit({ tracked: [".env"] }))), []);
});

test("should not flag: no git, and the .gitignore excludes it", () => {
  for (const ignore of [".env\n", ".env*\n!.env.example\n", "*.local\n", "/.env\n", "**/.env\n"]) {
    const name = ignore.includes("local") ? ".env.local" : ".env";
    assert.deepEqual(rule.run(project({ [name]: SECRET_ENV, ".gitignore": ignore })), [], ignore);
  }
});

test("should not flag: an old commit that only had public settings in .env", () => {
  const git = fakeGit({ commits: [{ id: "1a2b3c4", files: { ".env": PUBLIC_ENV } }] });
  assert.deepEqual(rule.run(project({}, git)), []);
});

test(".gitignore reader: the usual rules", () => {
  const files = [
    { path: ".gitignore", lines: ["# comment", "", ".env*", "!.env.example", "/secrets/", "build/", "*.log", "docs/**/private.md"] },
    { path: "web/.gitignore", lines: ["!.env.local"] },
  ];
  const ignored = gitignoreReader(files);
  const cases = {
    ".env": true,
    "server/.env.production": true,
    ".env.example": false,
    "web/.env.local": false, // re-included by the inner .gitignore
    "secrets/key.txt": true,
    "app/secrets/key.txt": false, // "/secrets/" is only the top folder
    "app/build/x.js": true,
    "logs/a.log": true,
    "docs/a/b/private.md": true,
    "docs/private.md": true,
    "src/app.ts": false,
  };
  for (const [path, want] of Object.entries(cases)) assert.equal(ignored(path), want, path);
});

test(".gitignore reader: lines that aren't rules", () => {
  assert.equal(parseRule("# a comment"), null);
  assert.equal(parseRule(""), null);
  assert.equal(parseRule("/"), null);
  assert.ok(parseRule("\\#not-a-comment").re.test("#not-a-comment"));
});

// From the M1 task 2 code review.
test("should flag: a .env saved in git that holds only placeholders now, but held a key in an old commit", () => {
  const git = fakeGit({ tracked: [".env"], commits: [{ id: "1a2b3c4", files: { ".env": "SESSION_SECRET=abcdef123456ghij" } }] });
  const out = rule.run(project({ ".env": "SESSION_SECRET=changeme\n" }, git));
  assert.deepEqual(show(out), [[".env", 1, "sure", "1a2b3c4"]]);
});

test("should not flag twice: a .env saved in git now is one finding, not one more per old commit", () => {
  const git = fakeGit({ tracked: [".env"], commits: [{ id: "1a2b3c4", files: { ".env": SECRET_ENV } }] });
  assert.deepEqual(show(rule.run(project({ ".env": SECRET_ENV }, git))), [[".env", 2, "sure", null]]);
});

test("a broken .gitignore pattern is skipped, as git does, and the check still runs", () => {
  assert.equal(parseRule("*.[z-a]"), null);
  const out = rule.run(project({ ".env": SECRET_ENV, ".gitignore": "*.[z-a]\nnode_modules\n" }));
  assert.deepEqual(show(out), [[".env", 2, "likely", null]]);
});
