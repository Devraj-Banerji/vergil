// "Just these files" mode, used by the safety net after each edit. It must give exactly the full check's
// answer for the files it is given, read nothing outside the project, and start no git program for a code
// edit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runChecks } from "../plugins/vergil/scripts/lib/engine.mjs";
import { readProject, importedFiles } from "../plugins/vergil/scripts/lib/files.mjs";
import { listSamples, materialize, cleanup, HERMETIC_GIT, FAKES } from "./helpers/sample.mjs";

const gitOptions = { env: HERMETIC_GIT };
const VERGIL = fileURLToPath(new URL("../plugins/vergil/scripts/vergil.mjs", import.meta.url));
const key = (f) => `${f.check}|${f.file}|${f.line}|${f.confidence}|${f.what}`;

for (const name of listSamples()) {
  test(`${name}: checking one file at a time gives the full check's findings for that file`, async () => {
    const dir = materialize(name);
    try {
      const full = await runChecks(dir, { gitOptions });
      const project = await readProject(dir);
      for (const file of project.files) {
        const want = full.findings.filter((f) => f.file === file.path && !f.commit).map(key);
        const got = await runChecks(dir, { gitOptions, only: [file.path] });
        assert.deepEqual(got.findings.map(key), want, file.path);
        assert.deepEqual(got.failed, [], file.path);
      }
    } finally {
      cleanup(dir);
    }
  });
}

/** A made-up git that counts how often it's asked anything. */
function countingGit() {
  const calls = [];
  const ask = (name, value) => (...a) => (calls.push(name), value);
  return { calls, git: { notes: [], available: ask("available", true), tracked: ask("tracked", new Set()), ignored: ask("ignored", new Set()), history: ask("history", null) } };
}

function tempProject(files) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "vergil-only-")));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

const APP = {
  "package.json": JSON.stringify({ name: "app", private: true, dependencies: { react: "^18.3.1" } }),
  "package-lock.json": "{}",
  ".env": `STRIPE_SECRET_KEY=${FAKES.stripe_live()}\n`,
  "src/App.tsx": "export const App = () => null;\n",
};

test("a code edit starts no git program; a .env or package.json edit asks git", async () => {
  const dir = tempProject(APP);
  try {
    let c = countingGit();
    await runChecks(dir, { git: c.git, only: ["src/App.tsx"] });
    assert.deepEqual(c.calls, []);
    c = countingGit();
    await runChecks(dir, { git: c.git, only: [".env"] });
    assert.ok(c.calls.includes("tracked") && !c.calls.includes("history"), c.calls.join());
    c = countingGit();
    await runChecks(dir, { git: c.git, only: ["package.json"] });
    assert.ok(c.calls.includes("ignored") && !c.calls.includes("history"), c.calls.join());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only the edited files' findings are reported, and the edited files are what's counted", async () => {
  const dir = tempProject({ ...APP, "src/admin.ts": `const k = "${FAKES.stripe_live()}";\n` });
  try {
    const c = countingGit();
    const r = await runChecks(dir, { git: c.git, only: ["src/App.tsx"] });
    assert.deepEqual([r.files, r.findings.length], [1, 0]);
    const r2 = await runChecks(dir, { git: c.git, only: [join(dir, "src", "admin.ts")] }); // a full path works too
    assert.deepEqual(r2.findings.map((f) => [f.check, f.file]), [[1, "src/admin.ts"]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a path outside the project, a missing file, or a file behind a shortcut is skipped, never read", async (t) => {
  const outside = tempProject({ "secret.ts": `const k = "${FAKES.stripe_live()}";\n` });
  const dir = tempProject(APP);
  try {
    const only = ["../" + outside.split(/[\\/]/).pop() + "/secret.ts", join(outside, "secret.ts"), "src/missing.ts"];
    let p = await readProject(dir, { only });
    assert.deepEqual(p.only, []);
    assert.deepEqual(p.files.map((f) => f.path).sort(), [".env", "package.json"], "only the project's own settings files were read");
    try {
      symlinkSync(outside, join(dir, "linked"), "junction"); // a folder shortcut; needs no admin rights on Windows
    } catch (err) {
      t.diagnostic(`shortcut not made (${err.code}), that part is skipped`);
      return;
    }
    p = await readProject(dir, { only: ["linked/secret.ts"] });
    assert.deepEqual(p.only, []);
    assert.ok(!p.files.some((f) => f.path.startsWith("linked/")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("a file that can't be checked is named in a note, and isn't counted as checked", async () => {
  const dir = tempProject({ ...APP, "public/logo.png": "\0PNG" });
  try {
    const c = countingGit();
    const r = await runChecks(dir, { git: c.git, only: ["src/missing.ts", "public/logo.png", "src/App.tsx"] });
    assert.equal(r.files, 1, "only App.tsx was read");
    assert.match(r.notes.join("\n"), /Not checked, because they aren't files Vergil checks in this project: src\/missing\.ts/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an edited file reached through a folder shortcut is checked as the real file", async (t) => {
  const dir = tempProject({ ...APP, "src/admin.ts": `const k = "${FAKES.stripe_live()}";\n` });
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "vergil-only-link-")));
  try {
    try {
      symlinkSync(join(dir, "src"), join(outside, "src-link"), "junction");
    } catch (err) {
      t.skip(`shortcut not made (${err.code})`);
      return;
    }
    const r = await runChecks(dir, { git: countingGit().git, only: [join(outside, "src-link", "admin.ts")] });
    assert.deepEqual(r.findings.map((f) => f.file), ["src/admin.ts"]);
  } finally {
    rmSync(outside, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a table made in one migration and protected in a later one isn't flagged when only the first is edited", async () => {
  const dir = tempProject({
    ...APP,
    "supabase/migrations/001_init.sql": "create table public.bookings (id uuid primary key, notes text);\n",
    "supabase/migrations/002_rls.sql": "alter table public.bookings enable row level security;\n",
  });
  try {
    const git = countingGit().git;
    assert.deepEqual((await runChecks(dir, { git, only: ["supabase/migrations/001_init.sql"] })).findings, []);
    // The twin: without the later migration, the table is open.
    rmSync(join(dir, "supabase/migrations/002_rls.sql"));
    assert.deepEqual((await runChecks(dir, { git, only: ["supabase/migrations/001_init.sql"] })).findings.map((f) => [f.check, f.line]), [[4, 1]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("git's notes about the files now are kept; its notes about old commits aren't, since they aren't read", async () => {
  const dir = tempProject(APP);
  try {
    const notes = ["This project isn't saved in git, so old commits weren't checked.", "Git couldn't list which files it ignores (locked)."];
    const git = { notes, available: () => true, tracked: () => null, ignored: () => null, history: () => null };
    const r = await runChecks(dir, { git, only: [".env"] });
    assert.deepEqual(r.notes, [notes[1]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the files an edited file imports are found: ./x, ../x, @/x, ~/x, a folder's index, and .js meaning .ts", () => {
  const paths = new Set(["server/ai.js", "lib/db.ts", "src/lib/auth.ts", "components/ui/index.tsx", "server/util.ts"]);
  const file = {
    path: "server/index.js",
    text: [
      'import { suggest } from "./ai.js";',
      'const db = require("../lib/db");',
      'import { auth } from "@/lib/auth";',
      'export { Button } from "~/components/ui";',
      'const u = await import("./util.js");',
      'import OpenAI from "openai";',
      'import x from "../../outside/thing";',
    ].join("\n"),
  };
  assert.deepEqual([...importedFiles(file, paths)].sort(), ["components/ui/index.tsx", "lib/db.ts", "server/ai.js", "server/util.ts", "src/lib/auth.ts"]);
});

test("the project's own import shortcuts are followed too: lib/ai, @lib/ai, #lib/ai; packages aren't", () => {
  const paths = new Set(["lib/ai.ts", "src/lib/db.ts", "lib/mail/index.ts"]);
  const file = { path: "app/api/chat/route.ts", text: 'import { ask } from "lib/ai";\nimport db from "@lib/db";\nimport m from "#lib/mail";\nimport OpenAI from "openai";\nimport { z } from "@supabase/supabase-js";' };
  assert.deepEqual([...importedFiles(file, paths)].sort(), ["lib/ai.ts", "lib/mail/index.ts", "src/lib/db.ts"]);
});

test("the command line takes --only=<file>, repeated", () => {
  const dir = tempProject({ ...APP, "src/admin.ts": `const k = "${FAKES.stripe_live()}";\n` });
  const vergil = (...args) => {
    try {
      return { code: 0, out: execFileSync(process.execPath, [VERGIL, "check", dir, ...args], { encoding: "utf8", stdio: "pipe" }) };
    } catch (err) {
      return { code: err.status, out: String(err.stdout) };
    }
  };
  try {
    const one = vergil("--only=src/App.tsx");
    assert.equal(one.code, 0);
    assert.match(one.out, /^Vergil checked 1 file and found no problems/);
    const two = vergil("--only=src/App.tsx", "--only=src/admin.ts", "--json");
    assert.equal(two.code, 1);
    const r = JSON.parse(two.out);
    assert.deepEqual([r.files, r.findings.map((f) => f.file)], [2, ["src/admin.ts"]]);
    // A mistyped option is an error, never a quiet full check.
    for (const bad of [["--only", "src/App.tsx"], ["--only="], ["--jsn"]]) assert.equal(vergil(...bad).code, 2, bad.join(" "));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("should not flag: after an edit of vite.config.ts, firebase.json is read too, as in the full check (M7 code review)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vergil-only-firebase-"));
  try {
    writeFileSync(join(dir, "vite.config.ts"), 'export default { build: { sourcemap: "hidden" } };\n');
    writeFileSync(join(dir, "firebase.json"), '{ "hosting": { "public": "dist", "ignore": ["**/*.map"] } }\n');
    writeFileSync(join(dir, "package-lock.json"), "{}");
    const only = await runChecks(dir, { only: [join(dir, "vite.config.ts")], git: { notes: [], available: () => false, tracked: () => null, ignored: () => null, history: () => null } });
    assert.deepEqual(only.findings.filter((f) => f.check === 12), []);
    writeFileSync(join(dir, "firebase.json"), '{ "hosting": { "public": "dist" } }\n');
    const again = await runChecks(dir, { only: [join(dir, "vite.config.ts")], git: { notes: [], available: () => false, tracked: () => null, ignored: () => null, history: () => null } });
    assert.deepEqual(again.findings.filter((f) => f.check === 12).map((f) => f.confidence), ["confirm"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
