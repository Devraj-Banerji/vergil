// The git module: it reads the project's git records correctly, and a project's own git settings can't make
// it start a program (decision 7). Every repo here is made in a temporary folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readdirSync, copyFileSync, realpathSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openGit, parseLog, unquotePath, SAFE_SETTINGS, SAFE_LOG_OPTIONS } from "../plugins/vergil/scripts/lib/git.mjs";
import { runChecks } from "../plugins/vergil/scripts/lib/engine.mjs";
import { gitIn, HERMETIC_GIT, FAKES } from "./helpers/sample.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "plugins", "vergil", "scripts", "vergil.mjs");
const base = realpathSync(tmpdir());
// Git looks for a repo in the folders above too; this stops it at the temp folder, whatever the computer.
const ENV = { ...HERMETIC_GIT, GIT_CEILING_DIRECTORIES: base };

function tempDir() {
  return mkdtempSync(join(base, "vergil-git-test-"));
}
function write(dir, files) {
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
}
function repo(commits) {
  const dir = tempDir();
  gitIn(dir, ["init", "-q"]);
  commits.forEach(({ files = {}, remove = [] }, i) => {
    write(dir, files);
    for (const p of remove) rmSync(join(dir, p));
    gitIn(dir, ["add", "-A"]);
    gitIn(dir, ["commit", "-q", "--allow-empty", "-m", `step ${i + 1}`], `2026-01-0${i + 1}T12:00:00Z`);
  });
  return dir;
}

test("parseLog reads added lines with their line numbers, and skips deleted files", () => {
  const out = [
    "\x01aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "",
    "diff --git a/src/a.ts b/src/a.ts",
    "index 1..2 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,3 +1,4 @@",
    " line one",
    "-old two",
    "+new two",
    "+++ an added line that starts with ++",
    " line three",
    "@@ -10 +11,2 @@",
    "+far down\r",
    "\\ No newline at end of file",
    "diff --git a/gone.ts b/gone.ts",
    "deleted file mode 100644",
    "--- a/gone.ts",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-bye",
    "\x01bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "",
    'diff --git "a/caf\\303\\251.ts" "b/caf\\303\\251.ts"',
    "new file mode 100644",
    "--- /dev/null",
    '+++ "b/caf\\303\\251.ts"',
    "@@ -0,0 +1 @@",
    "+x",
  ].join("\n");
  const changes = parseLog(out);
  assert.deepEqual(
    changes.map((c) => [c.commit, c.path, c.lines.map((l) => `${l.n}${l.added ? "+" : " "}${l.text}`)]),
    [
      ["aaaaaaa", "src/a.ts", ["1 line one", "2+new two", "3+++ an added line that starts with ++", "4 line three", "11+far down"]],
      ["bbbbbbb", "café.ts", ["1+x"]],
    ],
  );
});

test("unquotePath undoes git's quoting of unusual file names", () => {
  assert.equal(unquotePath("b/plain.ts"), "b/plain.ts");
  assert.equal(unquotePath('"b/we\\"ird\\tname.ts"'), 'b/we"ird\tname.ts');
  assert.equal(unquotePath('"b/caf\\303\\251.ts"'), "b/café.ts");
});

test("a folder that isn't in git: nothing is read, and the report says so", () => {
  const dir = tempDir();
  try {
    const git = openGit(dir, { env: ENV });
    assert.equal(git.available(), false);
    assert.equal(git.tracked(), null);
    assert.equal(git.history(), null);
    assert.deepEqual(git.notes, ["This project isn't saved in git, so old commits weren't checked."]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a repo: saved files, ignored files and every added line, on every branch", () => {
  const dir = repo([
    { files: { ".gitignore": ".env\n", "a.ts": "one\ntwo\n", "old.ts": "secret here\n" } },
    { files: { "a.ts": "one\ntwo\nthree\n" }, remove: ["old.ts"] },
  ]);
  try {
    gitIn(dir, ["checkout", "-q", "-b", "side"]);
    write(dir, { "side.ts": "only on a branch\n" });
    gitIn(dir, ["add", "-A"]);
    gitIn(dir, ["commit", "-q", "-m", "side"], "2026-01-09T12:00:00Z");
    gitIn(dir, ["checkout", "-q", "main"]);
    write(dir, { ".env": "A=1\n", "new.ts": "not saved yet\n" });

    const git = openGit(dir, { env: ENV });
    assert.equal(git.available(), true);
    assert.deepEqual([...git.tracked()].sort(), [".gitignore", "a.ts"]);
    assert.deepEqual([...git.ignored([".env", "new.ts"])], [".env"]);
    const added = git.history().changes.flatMap((c) => c.lines.filter((l) => l.added).map((l) => `${c.path}:${l.n}:${l.text}`));
    assert.ok(added.includes("a.ts:3:three"), "a later commit");
    assert.ok(added.includes("old.ts:1:secret here"), "a file deleted since");
    assert.ok(added.includes("side.ts:1:only on a branch"), "another branch");
    assert.deepEqual(git.notes, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a project in a subfolder of a repo: paths are the project's own, and only its history is read", () => {
  const dir = repo([{ files: { "web/lib/key.ts": "k\n", "other/x.ts": "elsewhere\n" } }]);
  try {
    const git = openGit(join(dir, "web"), { env: ENV });
    assert.deepEqual([...git.tracked()], ["lib/key.ts"]);
    assert.deepEqual(git.history().changes.map((c) => c.path), ["lib/key.ts"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a repo with no commits yet: nothing to read, no error", () => {
  const dir = tempDir();
  try {
    gitIn(dir, ["init", "-q"]);
    const git = openGit(dir, { env: ENV });
    assert.deepEqual(git.history(), { changes: [], partial: false });
    assert.deepEqual([...git.tracked()], []);
    assert.deepEqual(git.notes, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("installed packages and lock files in old commits aren't read", () => {
  const dir = repo([{ files: { "node_modules/x/index.js": "x\n", "package-lock.json": "{}\n", "src/a.ts": "a\n", "dist/b.js": "b\n" } }]);
  try {
    assert.deepEqual(openGit(dir, { env: ENV }).history().changes.map((c) => c.path), ["src/a.ts"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("git settings from the caller's environment (GIT_DIR) are ignored", () => {
  const mine = repo([{ files: { "mine.ts": "1\n" } }]);
  const other = repo([{ files: { "other.ts": "1\n" } }]);
  const before = process.env.GIT_DIR;
  try {
    process.env.GIT_DIR = join(other, ".git");
    assert.deepEqual([...openGit(mine, { env: ENV }).tracked()], ["mine.ts"]);
  } finally {
    if (before === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = before;
    rmSync(mine, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  }
});

test("the safe settings are on every git command", () => {
  for (const s of ["core.fsmonitor=false", "protocol.allow=never", "log.showSignature=false", "core.hooksPath=/dev/null"]) {
    assert.ok(SAFE_SETTINGS.includes(s), s);
  }
  for (const o of ["--no-textconv", "--no-ext-diff"]) assert.ok(SAFE_LOG_OPTIONS.includes(o), o);
});

/**
 * A booby-trapped repo: its own settings ask git to start a program (a file watcher, a text converter and an
 * outside diff program), each of which leaves a marker file. Vergil must leave no marker.
 */
function trappedRepo() {
  const dir = repo([{ files: { ".gitattributes": "*.ts diff=trap\n", "a.ts": `const k = "${FAKES.stripe_live()}";\n` } }]);
  write(dir, { "a.ts": "const k = process.env.KEY;\n" });
  gitIn(dir, ["add", "-A"]);
  gitIn(dir, ["commit", "-q", "-m", "key moved out"], "2026-01-08T12:00:00Z");
  const markers = mkdtempSync(join(base, "vergil-git-markers-"));
  const m = (name) => `${markers.split("\\").join("/")}/${name}`;
  gitIn(dir, ["config", "core.fsmonitor", `echo hit > '${m("fsmonitor")}'; false`]);
  gitIn(dir, ["config", "diff.trap.textconv", `echo hit > '${m("textconv")}'; cat`]);
  gitIn(dir, ["config", "diff.external", `echo hit > '${m("external")}'; true`]);
  gitIn(dir, ["config", "core.pager", `echo hit > '${m("pager")}'; cat`]);
  return { dir, markers };
}

test("control: the booby traps do go off when git is run without Vergil's safety settings", () => {
  const { dir, markers } = trappedRepo();
  try {
    gitIn(dir, ["status"]);
    gitIn(dir, ["log", "-p"]);
    assert.ok(existsSync(join(markers, "fsmonitor")), "file watcher started");
    assert.ok(existsSync(join(markers, "textconv")), "text converter started");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(markers, { recursive: true, force: true });
  }
});

test("a project's git settings can't make Vergil start a program", async () => {
  const { dir, markers } = trappedRepo();
  try {
    const git = openGit(dir, { env: ENV });
    git.tracked();
    git.ignored(["a.ts", ".env"]);
    const history = git.history();
    assert.ok(history.changes.length > 0, "the history was still read");
    const result = await runChecks(dir, { gitOptions: { env: ENV } });
    assert.deepEqual(readdirSync(markers), [], "no trap went off");
    // And the key in the first commit is found, with the text converter switched off.
    assert.deepEqual(result.findings.map((f) => [f.check, f.file, f.line, Boolean(f.commit)]), [[1, "a.ts", 1, true]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(markers, { recursive: true, force: true });
  }
});

test("a git.exe inside the project is never started (Windows)", { skip: process.platform !== "win32" }, () => {
  const dir = repo([{ files: { "a.ts": `const k = "${FAKES.stripe_live()}";\n` } }]);
  try {
    write(dir, { "a.ts": "const k = process.env.KEY;\n" });
    gitIn(dir, ["commit", "-qam", "moved"], "2026-01-08T12:00:00Z");
    // A stand-in program called git.exe: if it were started instead of git, nothing could be read.
    copyFileSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "whoami.exe"), join(dir, "git.exe"));
    const out = execFileSync(process.execPath, [CLI, "check", ".", "--json"], { cwd: dir, env: { ...process.env, ...ENV }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).toString();
    assert.fail(`expected exit 1 (a finding), got 0: ${out}`);
  } catch (err) {
    if (err.code === "ERR_ASSERTION") throw err;
    const result = JSON.parse(err.stdout);
    assert.deepEqual(result.notes, []);
    assert.ok(result.findings.some((f) => f.check === 1 && f.commit), "the old commit was read by the real git");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// From the M1 task 2 code review.
test("a file name with a space in it is read right (git adds a tab after such names)", () => {
  const dir = repo([{ files: { "my folder/a b.ts": "one\n" } }]);
  try {
    assert.deepEqual(openGit(dir, { env: ENV }).history().changes.map((c) => c.path), ["my folder/a b.ts"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("lines typed while resolving a merge, and stashed changes, are read too", () => {
  const dir = repo([{ files: { "a.ts": "a\nb\nc\n" } }]);
  try {
    gitIn(dir, ["checkout", "-q", "-b", "side"]);
    write(dir, { "a.ts": "a\nSIDE\nc\n" });
    gitIn(dir, ["commit", "-qam", "side"], "2026-01-02T12:00:00Z");
    gitIn(dir, ["checkout", "-q", "main"]);
    write(dir, { "a.ts": "a\nMAIN\nc\n" });
    gitIn(dir, ["commit", "-qam", "main"], "2026-01-03T12:00:00Z");
    try {
      gitIn(dir, ["merge", "-q", "side"]);
    } catch {
      // the conflict is the point
    }
    write(dir, { "a.ts": "a\nRESOLVED by hand\nc\n" });
    gitIn(dir, ["commit", "-qam", "merge"], "2026-01-04T12:00:00Z");
    write(dir, { "a.ts": "a\nRESOLVED by hand\nc\nSTASHED line\n" });
    gitIn(dir, ["stash", "-q"], "2026-01-05T12:00:00Z");
    const added = openGit(dir, { env: ENV }).history().changes.flatMap((c) => c.lines.filter((l) => l.added).map((l) => l.text));
    assert.ok(added.includes("RESOLVED by hand"), "the merge resolution");
    assert.ok(added.includes("STASHED line"), "the stash");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// From the M1 task 2 security review: a "partial clone" keeps some old files on a server, and reading them
// would make git download them. Tested by setting the settings a partial clone has, with no clone at all.
for (const [setting, value] of [["extensions.partialClone", "origin"], ["remote.origin.promisor", "true"]]) {
  test(`a partial clone (${setting}): old commits aren't read, the report says why, the rest still works`, () => {
    const dir = repo([{ files: { "a.ts": "one\n" } }]);
    try {
      gitIn(dir, ["config", setting, value]);
      const git = openGit(dir, { env: ENV });
      assert.equal(git.history(), null);
      assert.match(git.notes.join(" "), /partial copy.*old commits weren't checked/);
      assert.deepEqual([...git.tracked()], ["a.ts"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("should not flag as partial: a promisor setting that is switched off", () => {
  const dir = repo([{ files: { "a.ts": "one\n" } }]);
  try {
    gitIn(dir, ["config", "remote.origin.promisor", "false"]);
    assert.ok(openGit(dir, { env: ENV }).history().changes.length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("network is refused for each protocol by name, which a project's own setting can't beat", () => {
  for (const p of ["ext", "file", "ssh", "git", "http", "https"]) assert.ok(SAFE_SETTINGS.includes(`protocol.${p}.allow=never`), p);
});
