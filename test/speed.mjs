// Speed (M1, M2): the full check takes under 2 seconds on a ~30,000-line app, and "just these files" mode takes
// under 200 ms for one file, so the safety net can run after every edit. The safety net's two hook commands,
// Node's start-up included: under 1 s after an edit, under 2 s at session start. The best of 3 runs counts, so a
// moment of antivirus scanning doesn't fail the test. Times are inside the checker; the whole command, with
// Node starting up, is shown as a note.
// It runs on its own (npm run speed, and its own step in CI), because test files run side by side
// and would slow each other down: on a user's computer the checker runs alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { runChecks } from "../plugins/vergil/scripts/lib/engine.mjs";
import { cleanup, HERMETIC_GIT } from "./helpers/sample.mjs";
import { makeBig } from "./helpers/big.mjs";

const VERGIL = fileURLToPath(new URL("../plugins/vergil/scripts/vergil.mjs", import.meta.url));
const HOOK = fileURLToPath(new URL("../plugins/vergil/scripts/hook.mjs", import.meta.url));

async function bestOf3(fn) {
  let best = Infinity;
  let result;
  for (let i = 0; i < 3; i++) {
    const start = performance.now();
    result = await fn();
    best = Math.min(best, performance.now() - start);
  }
  return { ms: Math.round(best), result };
}

test("speed: under 2 s for the whole big app, under 200 ms for one file, and no false alarms", async (t) => {
  const big = makeBig();
  try {
    assert.ok(big.lines >= 30000, `${big.lines} lines`);
    // One file first: the safety net runs it in a fresh process, not after three full checks have filled
    // the memory (cleaning that up made it about 3 times slower).
    const one = await bestOf3(() => runChecks(big.dir, { gitOptions: { env: HERMETIC_GIT }, only: [big.someFile] }));
    const full = await bestOf3(() => runChecks(big.dir, { gitOptions: { env: HERMETIC_GIT } }));
    const command = await bestOf3(() => {
      try {
        execFileSync(process.execPath, [VERGIL, "check", big.dir, `--only=${big.someFile}`], { env: { ...process.env, ...HERMETIC_GIT }, stdio: "pipe" });
      } catch (err) {
        if (err.status !== 1) throw err; // 1 = problems found, which is still a finished run
      }
    });
    // The safety net's whole hook command after one edit, as Claude Code runs it.
    const hookInput = JSON.stringify({ session_id: "speed", tool_input: { file_path: join(big.dir, big.someFile) } });
    const hook = await bestOf3(() =>
      execFileSync(process.execPath, [HOOK, "after-edit"], { input: hookInput, env: { ...process.env, ...HERMETIC_GIT, CLAUDE_PROJECT_DIR: big.dir }, stdio: "pipe" }),
    );
    // And the session-start hook: the full check, old commits too, as Claude Code runs it.
    const startInput = JSON.stringify({ session_id: "speed", cwd: big.dir, hook_event_name: "SessionStart", source: "startup" });
    const start = await bestOf3(() =>
      execFileSync(process.execPath, [HOOK, "session-start"], { input: startInput, env: { ...process.env, ...HERMETIC_GIT, CLAUDE_PROJECT_DIR: big.dir }, stdio: "pipe" }),
    );
    t.diagnostic(`${big.lines} lines, ${full.result.files} files: full check ${full.ms} ms; one file ${one.ms} ms (${command.ms} ms as a command, Node's start-up included; the after-edit hook ${hook.ms} ms; the session-start hook ${start.ms} ms)`);
    assert.equal(String(hook.result), "", "a clean edit: the hook says nothing");
    assert.ok(hook.ms < 1000, `the after-edit hook took ${hook.ms} ms`);
    assert.equal(String(start.result), "", "a clean project: nothing at session start");
    assert.ok(start.ms < 2000, `the session-start hook took ${start.ms} ms`);
    assert.deepEqual(full.result.findings, [], "sample E's code has no problems, repeated or not");
    assert.deepEqual(one.result.files, 1);
    assert.ok(full.ms < 2000, `full check took ${full.ms} ms`);
    assert.ok(one.ms < 200, `one file took ${one.ms} ms`);
  } finally {
    cleanup(big.dir);
  }
});

test("speed: a crafted file with a very long line takes under 500 ms", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vergil-long-"));
  try {
    writeFileSync(join(dir, "min.js"), "password".repeat(5000));
    const { ms } = await bestOf3(() => runChecks(dir));
    assert.ok(ms < 500, `the checker took ${ms} ms on a long line`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
