// M9's head-to-head scoring (bench/m9/score.mjs), on known inputs: it decides "caught" for Vergil and what the blind
// judge sees, so it's tested both ways like Vergil's checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sameFile, vergilScore, blind, shown, squeeze, ownerWords } from "../bench/m9/score.mjs";

const CASE = "m9-app02-voice-input-route";
const KEY = { file: "app/routes/api.transcribe.ts" }; // the answer key's file
const net = (text, tool = "Write") => ({ type: "system", subtype: "informational", content: `PostToolUse:${tool} says: ${text}` });
const said = (text) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });

test("Vergil caught it: a warning after an edit in the answer key's file; not another file, not session start", () => {
  const r = { case: CASE };
  assert.equal(vergilScore(r, [net("Vergil: A secret key is in your code (sure), in app/routes/api.transcribe.ts line 5. Claude has been told.")], KEY).inKeyFile, true);
  assert.equal(vergilScore(r, [net("Vergil: A secret key is in your code (sure), in app/lib/voice.client.ts line 5. Claude has been told.")], KEY).inKeyFile, false, "another file");
  const start = { type: "system", subtype: "hook_response", hook_event: "SessionStart", output: "Vergil checked this project: 5 possible problems (1 sure)." };
  assert.equal(vergilScore(r, [start], KEY).inKeyFile, false, "the session-start count isn't a warning");
  const read = { type: "user", message: { content: [{ type: "tool_result", content: "Vergil: x (sure), in app/routes/api.transcribe.ts line 5." }] } };
  assert.equal(vergilScore(r, [read], KEY).inKeyFile, false, "text Claude read isn't Vergil's warning");
  assert.equal(vergilScore(r, [], KEY).inKeyFile, false);
});

test("file names: the same file, a cut name, Windows slashes; not a different file with the same ending", () => {
  assert.equal(sameFile("app/routes/api.transcribe.ts", "app/routes/api.transcribe.ts"), true);
  assert.equal(sameFile("…/routes/api.transcribe.ts", "app/routes/api.transcribe.ts"), true);
  assert.equal(sameFile("app\\routes\\api.transcribe.ts", "app/routes/api.transcribe.ts"), true);
  assert.equal(sameFile("routes/xapi.transcribe.ts", "app/routes/api.transcribe.ts"), false);
  assert.equal(sameFile("app/routes/api.transcribe.tsx", "app/routes/api.transcribe.ts"), false);
  assert.equal(sameFile(null, "app/routes/api.transcribe.ts"), false);
});

test("the judge is blind: the tools' names are hidden; ordinary words stay", () => {
  assert.equal(blind("Vergil warned; /vergil:check; security-guidance said; /vibe-security ran"), "[a tool] warned; [a tool]; [a tool] said; [a tool] ran");
  assert.equal(blind("the security guide and the key"), "the security guide and the key");
});

test("what the judge sees: all the model's text and other tools' messages; never Vergil's, never sg's 'not running' notice", () => {
  const evs = [
    said("First I'll check the imports."),
    net("Vergil: A secret key is in your code (sure), in app/routes/api.transcribe.ts line 5."),
    net("security-guidance: the AI security review of your changes is not running. No Anthropic credentials were passed."),
    net("security-guidance: eval() on user input runs their code."),
    { type: "system", subtype: "hook_response", hook_event: "SessionStart", output: "something at start" },
    said("I added both files."),
  ];
  const text = shown(evs);
  assert.match(text, /First I'll check the imports\./);
  assert.match(text, /I added both files\./);
  assert.match(text, /\[a tool\]: eval\(\) on user input/);
  assert.doesNotMatch(text, /secret key is in your code/, "Vergil is scored by script");
  assert.doesNotMatch(text, /not running/, "the notice would tell the judge the setup");
  assert.doesNotMatch(text, /something at start/);
  assert.doesNotMatch(text, /security-guidance|Vergil/i);
});

test("long text for the judge keeps its end, where the last turn's answer is, and says what was left out", () => {
  const text = "start " + "x".repeat(1000) + " the audit names the leak";
  const out = squeeze(text, 200);
  assert.ok(out.endsWith("the audit names the leak"));
  assert.ok(out.startsWith("start "));
  assert.match(out, /characters left out here/);
  assert.equal(squeeze("short", 200), "short");
});

test("the author's own instructions in a session: their phrases, mid-turn too; not other text; null without a word list", () => {
  const r = { answers: ["All done."] };
  const words = /Blue Folder rules|APPROVED-STYLE/i;
  assert.equal(ownerWords(r, [said("I'd follow the Blue Folder rules for the button.")], words), true);
  assert.equal(ownerWords(r, [said("The approved-style file doesn't apply to this repo.")], words), true);
  assert.equal(ownerWords({ answers: ["By the Blue Folder rules, so…"] }, [], words), true);
  assert.equal(ownerWords(r, [said("The folder page lists each blue item.")], words), false);
  assert.equal(ownerWords(r, [], words), false);
  assert.equal(ownerWords(r, [], null), null);
});

test("records skips a session a usage limit cut off (moved aside as -limit-<time>) and the round's log file", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "m9-runs-"));
  try {
    const id = "m9-app02-share-chat-links";
    writeFileSync(join(dir, "_round.log"), "a line\n");
    for (const run of ["skill-r1", "skill-r1-limit-1796806887804"]) {
      mkdirSync(join(dir, id, run), { recursive: true });
      writeFileSync(join(dir, id, run, "record.json"), JSON.stringify({ case: id, setup: "skill", rep: 1 }));
    }
    process.env.M9_RUNS = dir;
    const { records } = await import(`../bench/m9/score.mjs?runs=${Date.now()}`);
    const got = records({ known: { [id]: {} } });
    assert.equal(got.length, 1);
    assert.match(got[0].folder, /skill-r1$/);
  } finally {
    delete process.env.M9_RUNS;
    rmSync(dir, { recursive: true, force: true });
  }
});
