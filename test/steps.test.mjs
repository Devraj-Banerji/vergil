// Sample A built step by step (fixtures/salon-bookings/steps.json), which is how the safety net is used:
// after each edit, checking just the edited files must report exactly what that step lists, so each planted
// problem appears in the edit that adds it and half-written code raises no false alarm. The full check must
// agree, and after the last step the folder is the finished app, which matches its answer key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runChecks } from "../plugins/vergil/scripts/lib/engine.mjs";
import { readProject } from "../plugins/vergil/scripts/lib/files.mjs";
import { FIXTURES, answerKey, applyStep, appFiles, emptySampleDir, cleanup } from "./helpers/sample.mjs";
import { noGit } from "./helpers/project.mjs";
import { compare } from "./score.mjs";

const NAME = "salon-bookings";
const { steps } = JSON.parse(readFileSync(join(FIXTURES, NAME, "steps.json"), "utf8"));
const keys = (list) => list.map((f) => `${f.check}|${f.file}|${f.line}`).sort();

test("sample A, built step by step: each step's edit reports exactly its own problems, and nothing else", async () => {
  const dir = emptySampleDir();
  try {
    const byFile = new Map(); // what each file must hold now: the finds of the last step that wrote it
    for (const [i, step] of steps.entries()) {
      const label = `step ${i + 1} (${step.about})`;
      const written = applyStep(NAME, dir, step);
      const edit = await runChecks(dir, { git: noGit(), only: written });
      assert.deepEqual(edit.failed, [], label);
      assert.deepEqual(keys(edit.findings), keys(step.finds), label);

      for (const file of written) byFile.set(file, step.finds.filter((f) => f.file === file));
      const full = await runChecks(dir, { git: noGit() });
      assert.deepEqual(full.failed, [], label);
      assert.deepEqual(keys(full.findings), keys([...byFile.values()].flat()), `${label}, full check`);
    }

    // The end: exactly the finished app, and its answer key (check 2 comes from the .gitignore here, no git).
    const project = await readProject(dir);
    const app = appFiles(NAME);
    assert.deepEqual(project.paths, Object.keys(app).sort(), "the same files as app/");
    for (const f of project.files) assert.equal(f.text, app[f.path], f.path);
    const score = compare(answerKey(NAME), await runChecks(dir, { git: noGit() }));
    assert.deepEqual([score.missed, score.falseAlarms], [[], []]);
  } finally {
    cleanup(dir);
  }
});

test("every finished file of sample A is used by some step, and every step folder is used", () => {
  const used = new Set(steps.flatMap((s) => s.app ?? []));
  const app = Object.keys(appFiles(NAME)).map((p) => (p === ".gitignore" ? "_gitignore" : p));
  assert.deepEqual(app.filter((p) => !used.has(p)), []);
  for (const s of steps) if (s.files) assert.ok(s.files.startsWith("steps/"), s.files);
});
