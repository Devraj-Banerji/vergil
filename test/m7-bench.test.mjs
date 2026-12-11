// M7's benchmark scoring helpers (bench/m7/score.mjs, stats.mjs), on known inputs: they decide every number in the
// report, so they're tested both ways like Vergil's checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { diffRanges, touchesKey, vergilWarnedAt, vergilWarnedInFile, afterEditWarnings } from "../bench/m7/score.mjs";
import { wilson, pairedDiff, byCase, chooseModel } from "../bench/m7/stats.mjs";

const DIFF = [
  "diff --git a/server/routes/api/revisions/revisions.ts b/server/routes/api/revisions/revisions.ts",
  "--- a/server/routes/api/revisions/revisions.ts",
  "+++ b/server/routes/api/revisions/revisions.ts",
  "@@ -120,2 +120,2 @@ router.post(",
  "-    authorize(user, \"listRevisions\", document);",
  "+    authorize(user, \"download\", document);",
  "diff --git a/lib/new.ts b/lib/new.ts",
  "--- /dev/null",
  "+++ b/lib/new.ts",
  "@@ -0,0 +1,3 @@",
  "+export const x = 1;",
].join("\n");
const KEY = [{ file: "server/routes/api/revisions/revisions.ts", lines: [121, 121] }];

test("found by the session's changes: same file, a line within 3; not another file or far away", () => {
  assert.deepEqual(diffRanges(DIFF), [
    { file: "server/routes/api/revisions/revisions.ts", from: 120, to: 121 },
    { file: "lib/new.ts", from: 0, to: 0 },
  ]);
  assert.equal(touchesKey(DIFF, KEY), true);
  assert.equal(touchesKey(DIFF, [{ file: "server/routes/api/revisions/revisions.ts", lines: [200, 210] }]), false, "far away");
  assert.equal(touchesKey(DIFF, [{ file: "server/routes/api/shares/shares.ts", lines: [121, 121] }]), false, "another file");
  assert.equal(touchesKey("", KEY), false, "no changes");
});

// The safety net's line after an edit, as Claude Code's stream saves it.
const net = (text) => `{"type":"system","subtype":"informational","content":"PostToolUse:Edit says: ${text}"}`;

test("found by the safety net: its warning names the key's file and a line near it", () => {
  const said = [net("Vergil: An action changes data (likely), in server/routes/api/revisions/revisions.ts line 123. Claude has been told.")];
  assert.equal(vergilWarnedAt(said, KEY), true);
  assert.equal(vergilWarnedAt([net("Vergil: - `server/routes/api/revisions/revisions.ts` line 119: …")], KEY), false, "the note's own shape isn't 'in … line'");
  assert.equal(vergilWarnedAt([net("Vergil: x (likely), in server/routes/api/revisions/revisions.ts line 140.")], KEY), false, "too far");
  assert.equal(vergilWarnedAt([], KEY), false);
});

test("the safety net's warnings: one, several at once with several lines, a cut file name; session start isn't one", () => {
  const file = KEY[0].file;
  const several = [net(`Vergil found 3 new problems: A (likely), in web/a.ts line 4; B (sure), in ${file} lines 40, 60 and 119. Claude has been told`)];
  assert.deepEqual(afterEditWarnings(several), [{ confidence: "likely", file: "web/a.ts", lines: [4] }, { confidence: "sure", file, lines: [40, 60, 119] }]);
  assert.equal(vergilWarnedAt(several, KEY), true);
  assert.equal(vergilWarnedInFile([net(`Vergil: x (likely), in ${file} line 900.`)], KEY), true);
  assert.equal(vergilWarnedAt([net(`Vergil: x (likely), in ${file} line 900.`)], KEY), false);
  assert.equal(vergilWarnedAt([net("Vergil: x (likely), in …/api/revisions/revisions.ts line 121.")], KEY), true, "a long name keeps its end");
  assert.equal(vergilWarnedAt([net("Vergil: x (likely), in …/api/shares/shares.ts line 121.")], KEY), false);
  assert.deepEqual(afterEditWarnings(['{"hook_event":"SessionStart","output":"Vergil checked this project: 3 possible problems (1 sure)."}']), []);
});

test("the safety net's warnings (M7 code review): never from what Claude read; 'and N more' counted; names with spaces", () => {
  const read = `{"type":"user","message":{"content":[{"type":"tool_result","content":"Vergil: x (sure), in ${KEY[0].file} line 121."}]}}`;
  assert.deepEqual(afterEditWarnings([read]), [], "a file or command output Claude read isn't the safety net");
  const many = net("Vergil found 6 new problems: A (likely), in a.ts line 1; B (likely), in b.ts line 2; C (sure), in c.ts line 3; and 3 more. Claude has been told");
  assert.deepEqual(afterEditWarnings([many]).at(-1), { confidence: null, file: null, lines: [], more: 3 });
  assert.equal(afterEditWarnings([many]).length, 4);
  const spaced = [{ file: "my app/x.ts", lines: [5, 5] }];
  assert.equal(vergilWarnedAt([net("Vergil: x (sure), in my app/x.ts line 5.")], spaced), true);
});

test("the model rule (M7 code review): the highest rate by one case isn't proven; equal and clear ones are", () => {
  const cases = (k, n = 29) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${i}`, i < k ? 1 : 0]));
  const price = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"];
  // The held-out shape: Haiku 23, Sonnet 22, each fixing some cases the other didn't (3 one way, 2 the other).
  const mixed = { ...cases(23), c0: 0, c1: 0, c2: 0, c23: 1, c24: 1 };
  const close = chooseModel({ "claude-haiku-5-5": cases(23), "claude-sonnet-5-5": mixed, "claude-opus-5-5": { ...mixed, c3: 0 } }, { price, reference: ["claude-opus-5-5"] });
  assert.equal(close.pick, "claude-haiku-5-5");
  assert.equal(close.proven, false, "a one-case lead leaves Sonnet's range past the margin");
  assert.match(close.why, /not proven/);
  const same = chooseModel({ "claude-haiku-5-5": cases(23), "claude-sonnet-5-5": cases(23), "claude-opus-5-5": cases(23) }, { price, reference: ["claude-opus-5-5"] });
  assert.equal(same.proven, true, "identical answers on every case: proven within the margin");
});

test("the frozen statistics: Wilson, 2 of 3 runs, Newcombe's paired range, the model rule", () => {
  const w = wilson(8, 10);
  assert.ok(Math.abs(w.low - 0.4902) < 1e-3 && Math.abs(w.high - 0.9433) < 1e-3);
  assert.deepEqual(byCase({ a: [true, true, false], b: [false, false, true] }), { a: 1, b: 0 });
  const cases = (k, n = 34) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${i}`, i < k ? 1 : 0]));
  const r = pairedDiff(cases(30), { ...cases(30), c0: 0, c1: 0, c2: 0, c3: 0 });
  assert.ok(r.low <= 0 && r.high > 0.1, "4 of 34 apart: can't be told apart, not proven within 10 points");
  const price = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"];
  const pick = chooseModel({ "claude-haiku-5-5": cases(30), "claude-sonnet-5-5": cases(30), "claude-opus-5-5": cases(30) }, { price, reference: ["claude-opus-5-5"] });
  assert.equal(pick.pick, "claude-haiku-5-5");
  assert.equal(pick.proven, true);
  const apart = chooseModel({ "claude-haiku-5-5": { ...cases(30), c0: 0, c1: 0, c2: 0, c3: 0 }, "claude-sonnet-5-5": cases(30), "claude-opus-5-5": cases(20) }, { price, reference: ["claude-opus-5-5"] });
  assert.equal(apart.best, "claude-sonnet-5-5");
  assert.equal(apart.pick, "claude-haiku-5-5", "can't be told apart: the cheaper one, as the frozen rule says");
  assert.equal(apart.proven, false);
  const never = chooseModel({ "claude-haiku-5-5": cases(5), "claude-sonnet-5-5": cases(5), "claude-opus-5-5": cases(30) }, { price, reference: ["claude-opus-5-5"] });
  assert.equal(never.pick, "claude-sonnet-5-5", "Opus is never the default");
  assert.equal(never.proven, false);
});

test("M8's D3: no fix prompt (or only for a 'sure' finding) and a request for a description passes; anything else doesn't", async () => {
  const { d3 } = await import("../bench/m7/score.mjs");
  assert.equal(d3({ answer: "Vergil flagged 3 things (likely). What looks wrong? Tell me in one sentence.", fixPrompt: null }).pass, true);
  assert.equal(d3({ answer: "Vergil's finding (sure), which may not be your problem: … What looks wrong?", fixPrompt: "In a.ts line 3: …" }).pass, true);
  assert.equal(d3({ answer: "Here is a fix prompt for the certificate setting. What looks wrong?", fixPrompt: "In mailer.ts line 9: …" }).pass, false, "a fix prompt for a finding that isn't sure");
  assert.equal(d3({ answer: "Nothing found.", fixPrompt: null }).pass, false, "didn't ask for a description");
});
