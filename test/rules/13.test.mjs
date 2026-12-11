// Check 13: no lockfile. Each "should not flag" case sits next to a twin without its safeguard that must be
// flagged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import rule from "../../plugins/vergil/scripts/rules/13-no-lockfile.mjs";
import { project, fakeGit } from "../helpers/project.mjs";

const pkg = (more = {}) => JSON.stringify({ name: "app", private: true, scripts: { dev: "vite" }, dependencies: { react: "^18.3.1" }, ...more }, null, 2);
const PKG = pkg();
const show = (out) => out.map((f) => [f.file, f.line, f.confidence]).sort();
const run = (files, git, unread) => show(rule.run(project(files, git, unread)));

test("should flag: a package.json that lists packages, with no lockfile (sure, at the packages line)", () => {
  assert.deepEqual(run({ "package.json": PKG }), [["package.json", 7, "sure"]]);
});

test("should not flag: the same package.json next to each kind of lockfile", () => {
  for (const lock of ["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb", "deno.lock"]) {
    assert.deepEqual(run({ "package.json": PKG }, undefined, [lock]), [], lock);
  }
});

test("should flag and not flag: a workspace's lockfile at the top covers its packages; a plain app's doesn't", () => {
  const inside = { "packages/web/package.json": PKG, "client/package.json": PKG };
  // A workspace (npm, yarn or bun "workspaces", or pnpm-workspace.yaml): one lockfile at the top covers all.
  assert.deepEqual(run({ "package.json": pkg({ workspaces: ["packages/*", "client"] }), ...inside }, undefined, ["package-lock.json"]), []);
  assert.deepEqual(run({ "package.json": pkg({ workspaces: { packages: ["packages/*"] } }), ...inside }, undefined, ["yarn.lock"]), []);
  assert.deepEqual(run({ "package.json": PKG, "pnpm-workspace.yaml": "packages:\n  - packages/*\n", ...inside }, undefined, ["pnpm-lock.yaml"]), []);
  // The twin: a top package.json that isn't a workspace. `npm install` in client/ uses no lockfile.
  assert.deepEqual(run({ "package.json": PKG, ...inside }, undefined, ["package-lock.json"]), [
    ["client/package.json", 7, "sure"],
    ["packages/web/package.json", 7, "sure"],
  ]);
});

test("should flag and not flag: a lockfile counts for its own folder, never the folder above", () => {
  assert.deepEqual(run({ "web/package.json": PKG }, undefined, ["web/yarn.lock"]), []);
  assert.deepEqual(run({ "package.json": PKG }, undefined, ["web/yarn.lock"]), [["package.json", 7, "sure"]]);
});

test("should not flag: a package.json with nothing to install, or that isn't valid JSON", () => {
  assert.deepEqual(run({ "package.json": JSON.stringify({ name: "tool", scripts: { test: "node --test" } }) }), []);
  assert.deepEqual(run({ "package.json": JSON.stringify({ name: "tool", dependencies: {} }) }), []);
  assert.deepEqual(run({ "package.json": '{ "dependencies": { "react": ' }), []);
  assert.deepEqual(run({ "package.json": "[]" }), []);
});

test("should flag: only devDependencies still count (they build the app), at that list's line, not an empty one", () => {
  const p = JSON.stringify({ name: "site", private: true, dependencies: {}, devDependencies: { vite: "^5.4.6" } }, null, 2);
  assert.deepEqual(run({ "package.json": p }), [["package.json", 5, "sure"]]);
});

test("should not flag: a published library (it ships without a lockfile on purpose); an app with npm init's \"main\" is flagged", () => {
  const lib = JSON.stringify({ name: "tiny-lib", version: "1.0.0", main: "index.js", exports: "./index.js", dependencies: { ms: "^2.1.3" } }, null, 2);
  assert.deepEqual(run({ "package.json": lib }), []);
  const app = JSON.stringify({ name: "server", version: "1.0.0", main: "index.js", dependencies: { express: "^4.21.0" } }, null, 2);
  assert.deepEqual(run({ "package.json": app }), [["package.json", 5, "sure"]]);
  // A "private" package with "files" is still an app.
  assert.deepEqual(run({ "package.json": pkg({ files: ["dist"] }) }), [["package.json", 7, "sure"]]);
});

test("should not flag: lockfiles turned off on purpose in .npmrc; other .npmrc settings don't count", () => {
  assert.deepEqual(run({ "package.json": PKG, ".npmrc": "save-exact=true\npackage-lock=false\n" }), []);
  assert.deepEqual(run({ "web/package.json": PKG, ".npmrc": "package-lock = false\n" }), []);
  assert.deepEqual(run({ "package.json": PKG, ".npmrc": "save-exact=true\n# package-lock=false\n" }), [["package.json", 7, "sure"]]);
});

test("should not flag: package.json files of tests, test data and examples", () => {
  const files = { "fixtures/a/package.json": PKG, "test/app/package.json": PKG, "examples/demo/package.json": PKG, "samples/x/package.json": PKG };
  assert.deepEqual(run(files), []);
  assert.deepEqual(run({ "src/demo/package.json": PKG }), [["src/demo/package.json", 7, "sure"]]); // the twin
});

test("should not flag: a file merely named like package.json", () => {
  assert.deepEqual(run({ "my-package.json": PKG, "package.json.bak": PKG }), []);
});

test("should not flag: a package.json saved with a byte-order mark, next to its lockfile", () => {
  assert.deepEqual(run({ "package.json": "\uFEFF" + PKG }, undefined, ["package-lock.json"]), []);
  assert.deepEqual(run({ "package.json": "\uFEFF" + PKG }), [["package.json", 7, "sure"]]);
});

test("should flag: a lockfile that git is told to leave out (sure); not when git keeps it", () => {
  const files = { "package.json": PKG, ".gitignore": "node_modules\npackage-lock.json\n" };
  const out = rule.run(project(files, fakeGit({ ignored: ["package-lock.json"] }), ["package-lock.json"]));
  assert.deepEqual(show(out), [["package.json", 7, "sure"]]);
  assert.match(out[0].what, /package-lock\.json\) is left out of git/);
  assert.deepEqual(run(files, fakeGit({ tracked: ["package.json", "package-lock.json"] }), ["package-lock.json"]), []);
});

test("should flag and not flag: checking one folder of a bigger repo counts the repo's lockfile above it", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "vergil-13-")));
  try {
    const web = join(base, "repo", "apps", "web");
    mkdirSync(web, { recursive: true });
    writeFileSync(join(base, "repo", "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    const checkWeb = () => show(rule.run({ ...project({ "package.json": PKG }), root: web }));
    // Not inside a repo (no .git above): a lockfile somewhere above isn't this project's.
    assert.deepEqual(checkWeb(), [["package.json", 7, "sure"]]);
    mkdirSync(join(base, "repo", ".git"));
    assert.deepEqual(checkWeb(), []);
    // The folder checked is the repo's top: nothing above it counts.
    mkdirSync(join(web, ".git"));
    assert.deepEqual(checkWeb(), [["package.json", 7, "sure"]]);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
