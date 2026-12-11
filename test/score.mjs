// Scores the checker against each sample's answer key: found, missed, false alarms.
//   npm run score                    score every sample
//   npm run sample -- craft-shop     copy one sample, with fake keys filled in, to a temp folder
// Answer-key entries for checks that aren't built yet are left out of the score. An entry with
// "history": true is a problem in an old commit (the finding has a commit id).
import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";
import { listSamples, answerKey, materialize, cleanup, HERMETIC_GIT } from "./helpers/sample.mjs";
import { runChecks } from "../plugins/vergil/scripts/lib/engine.mjs";

const keyOf = (f) => `${f.check}|${f.file}|${f.line}|${f.history || f.commit ? "old commit" : "now"}`;

/** Compares a checker result with an answer key. Pure, so it can be tested on its own. */
export function compare(expected, result) {
  const built = new Set(result.checks);
  const want = expected.findings.filter((f) => built.has(f.check));
  const got = result.findings;
  const wantKeys = new Set(want.map(keyOf));
  const gotKeys = new Set(got.map(keyOf));
  return {
    found: want.filter((f) => gotKeys.has(keyOf(f))),
    missed: want.filter((f) => !gotKeys.has(keyOf(f))),
    falseAlarms: got.filter((f) => !wantKeys.has(keyOf(f))),
  };
}

/** Copies a sample, runs the checker on it, compares, and cleans up. */
export async function scoreSample(name) {
  const dir = materialize(name);
  try {
    // The computer's own git settings are left out, so every computer scores the same.
    const result = await runChecks(dir, { gitOptions: { env: HERMETIC_GIT } });
    return { name, ...compare(answerKey(name), result), failed: result.failed, notes: result.notes };
  } finally {
    cleanup(dir);
  }
}

async function printScores() {
  const rows = [];
  for (const name of listSamples()) rows.push(await scoreSample(name));
  const pad = (s, n) => String(s).padEnd(n);
  console.log(`${pad("sample", 20)}${pad("found", 8)}${pad("missed", 8)}false alarms`);
  for (const r of rows) console.log(`${pad(r.name, 20)}${pad(r.found.length, 8)}${pad(r.missed.length, 8)}${r.falseAlarms.length}`);
  for (const r of rows) {
    for (const f of r.missed) console.log(`  ${r.name}: MISSED check ${f.check} at ${f.file}:${f.line}${f.history ? " (old commit)" : ""} (${f.note ?? ""})`);
    for (const f of r.falseAlarms) console.log(`  ${r.name}: FALSE ALARM check ${f.check} at ${f.file}:${f.line}${f.commit ? ` (old commit ${f.commit})` : ""} (${f.what})`);
    for (const c of r.failed) console.log(`  ${r.name}: check ${c} crashed`);
  }
  const perfect = rows.every((r) => !r.missed.length && !r.falseAlarms.length && !r.failed.length);
  console.log(perfect ? "\nEvery sample matches its answer key." : "\nSome samples don't match their answer key.");
  return perfect ? 0 : 1;
}

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  const args = process.argv.slice(2);
  if (args[0] === "--copy") {
    if (!args[1]) {
      console.log(`Which sample? One of: ${listSamples().join(", ")}`);
      process.exitCode = 2;
    } else {
      const dir = materialize(args[1]);
      console.log(`Copied ${args[1]} to:\n${dir}\nCheck it with:\nnode plugins/vergil/scripts/vergil.mjs check "${dir}"`);
    }
  } else {
    process.exitCode = await printScores();
  }
}
