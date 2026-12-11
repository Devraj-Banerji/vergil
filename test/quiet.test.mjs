// M2 task 2: the session-start check, "stop warning me" (/vergil:quiet), and the full report's marks.
// At session start a new problem gives one line for the user and nothing for Claude (0 tokens); a silenced
// finding never alerts but is still in /vergil:check; records a repo ships are ignored.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEdit, sessionStart, startLine } from "../plugins/vergil/scripts/hook.mjs";
import { quiet } from "../plugins/vergil/scripts/vergil.mjs";
import { readState, placeOf, findingIds } from "../plugins/vergil/scripts/lib/state.mjs";
import { runChecks } from "../plugins/vergil/scripts/lib/engine.mjs";
import { FIXTURES, materialize, cleanup, fillFakes, HERMETIC_GIT } from "./helpers/sample.mjs";
import { noGit } from "./helpers/project.mjs";
import { homedir, tmpdir } from "node:os";
import { writeState } from "../plugins/vergil/scripts/lib/state.mjs";

const VERGIL = fileURLToPath(new URL("../plugins/vergil/scripts/vergil.mjs", import.meta.url));
const HOOK = fileURLToPath(new URL("../plugins/vergil/scripts/hook.mjs", import.meta.url));
const KEY_FILE = fillFakes(readFileSync(join(FIXTURES, "craft-shop", "app", "lib", "stripe.ts"), "utf8"));

const write = (dir, file, text) => {
  mkdirSync(join(dir, file, ".."), { recursive: true });
  writeFileSync(join(dir, file), text);
};
const start = (dir, { session = "s1", ...opts } = {}) =>
  sessionStart({ session_id: session, cwd: dir, hook_event_name: "SessionStart", source: "startup" }, { root: dir, git: noGit(), ...opts });
const edit = (dir, file) => afterEdit({ session_id: "s1", cwd: dir, tool_name: "Write", tool_input: { file_path: join(dir, file) } }, { root: dir, git: noGit() });
/** The code of the first finding in `file`, as /vergil:check shows it: the first 6 characters of its id (M7). */
async function codeOf(dir, file) {
  const r = await runChecks(dir, { git: noGit() });
  return findingIds(r.findings)[r.findings.findIndex((f) => f.file === file)].slice(0, 6);
}
const vergil = (dir, ...args) => spawnSync(process.execPath, [VERGIL, ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, ...HERMETIC_GIT, CLAUDE_PROJECT_DIR: dir } });

test("session start: the first run gives the count once, for the user only; the next start is silent", async () => {
  const dir = materialize("craft-shop");
  try {
    const all = (await runChecks(dir, { git: noGit() })).findings;
    const counted = all.filter((f) => f.confidence !== "confirm"); // "please confirm" never interrupts
    const sure = all.filter((f) => f.confidence === "sure").length;
    assert.ok(counted.length > 1 && sure > 0 && all.some((f) => f.confidence === "confirm"), "the sample has all three kinds");
    const first = await start(dir);
    assert.deepEqual(Object.keys(first), ["systemMessage"], "nothing for Claude: 0 tokens");
    assert.equal(first.systemMessage, `Vergil checked this project: ${counted.length} possible problems (${sure} sure). Type /vergil:check to see them.`);
    assert.equal(Object.keys(readState(dir).state.known).length, all.length, "the 'please confirm' ones are recorded too");
    assert.equal(await start(dir), null, "nothing new");
    assert.equal(await start(dir, { session: "s2" }), null, "a new session, still nothing new");
  } finally {
    cleanup(dir);
  }
});

test("session start: a problem added outside Claude is reported at the next start; one Claude made isn't repeated", async () => {
  const dir = materialize("craft-shop");
  try {
    await start(dir);
    write(dir, "lib/pay.ts", KEY_FILE); // an edit made outside Claude: no after-edit hook ran
    assert.equal((await start(dir)).systemMessage, "Vergil: 1 new possible problem since last time (1 sure). Type /vergil:check to see it.");
    write(dir, "lib/pay2.ts", KEY_FILE);
    assert.ok(await edit(dir, "lib/pay2.ts"), "Claude's edit: the safety net spoke then");
    assert.equal(await start(dir), null, "so the next start doesn't say it again");
  } finally {
    cleanup(dir);
  }
});

test("session start: a fixed problem is forgotten, so if it comes back it's new again", async () => {
  const dir = materialize("clean-studio");
  try {
    write(dir, "lib/pay.ts", KEY_FILE);
    assert.match((await start(dir)).systemMessage, /^Vergil checked this project: 1 possible problem \(1 sure\)\. Type \/vergil:check to see it\.$/);
    write(dir, "lib/pay.ts", "export const pay = () => null;\n");
    assert.equal(await start(dir), null);
    assert.deepEqual(readState(dir).state.known, {}, "nothing known any more");
    write(dir, "lib/pay.ts", KEY_FILE);
    assert.match((await start(dir)).systemMessage, /^Vergil: 1 new possible problem since last time/);
  } finally {
    cleanup(dir);
  }
});

test("should not flag: a clean project at session start prints nothing and leaves no records (the real command)", () => {
  const dir = materialize("clean-studio");
  try {
    const r = spawnSync(process.execPath, [HOOK, "session-start"], {
      input: JSON.stringify({ session_id: "s1", cwd: dir, hook_event_name: "SessionStart", source: "startup" }),
      encoding: "utf8",
      env: { ...process.env, ...HERMETIC_GIT, CLAUDE_PROJECT_DIR: dir },
      timeout: 30000,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "");
    assert.equal(readState(dir).found, false);
  } finally {
    cleanup(dir);
  }
});

test("should flag once per session: a check that crashes at session start is reported, not hidden", async () => {
  const dir = materialize("clean-studio");
  const rules = [{ check: 99, run: () => { throw new Error("boom"); } }];
  try {
    assert.match((await start(dir, { rules })).systemMessage, /couldn't run check 99 on this project/);
    assert.equal(await start(dir, { rules }), null, "same session: said once");
    assert.match((await start(dir, { rules, session: "s2" })).systemMessage, /check 99/, "a new session: said again");
    assert.equal(await sessionStart({}, { root: null }), null, "no project: silent");
  } finally {
    cleanup(dir);
  }
});

test("the session-start line counts in plain words", () => {
  assert.equal(startLine([{ confidence: "likely" }], false), "Vergil: 1 new possible problem since last time. Type /vergil:check to see it.");
  assert.equal(
    startLine([{ confidence: "sure" }, { confidence: "confirm" }, { confidence: "sure" }], true),
    "Vergil checked this project: 3 possible problems (2 sure). Type /vergil:check to see them.",
  );
});

test("should not flag: a silenced finding never alerts, after an edit or at session start, but the full report still lists it", async () => {
  const dir = materialize("clean-studio");
  try {
    write(dir, "lib/pay.ts", KEY_FILE);
    const code = await codeOf(dir, "lib/pay.ts");
    const done = await quiet(dir, [code], { git: noGit() });
    assert.equal(done.code, 0);
    assert.match(done.text, new RegExp(`^Silenced ${code}: A secret key is written in your code \\(sure\\), in lib/pay\\.ts line 4\\.`));
    assert.equal(await edit(dir, "lib/pay.ts"), null, "after an edit");
    assert.equal(await start(dir), null, "at session start");
    const report = vergil(dir, "check", ".");
    assert.equal(report.status, 1);
    assert.match(report.stdout, new RegExp(`A secret key is written in your code \\(sure, code ${code}, silenced by you\\)`));
    const json = JSON.parse(vergil(dir, "check", ".", "--json").stdout);
    assert.deepEqual(json.findings.map((f) => [f.code, f.silenced]), [[code, true]]);
    assert.equal((await quiet(dir, [code], { git: noGit() })).text.startsWith("Already silenced"), true);

    // Brought back: no longer marked, and the next session start warns again.
    const back = await quiet(dir, ["undo", code]);
    assert.equal(back.code, 0);
    assert.match(back.text, new RegExp(`^Brought back ${code}`));
    assert.doesNotMatch(vergil(dir, "check", ".").stdout, /silenced by you/);
    assert.match((await start(dir)).systemMessage, /^Vergil: 1 new possible problem since last time \(1 sure\)/);
  } finally {
    cleanup(dir);
  }
});

test("/vergil:quiet lists what is silenced, and refuses a bad or unknown code", async () => {
  const dir = materialize("clean-studio");
  try {
    write(dir, "lib/pay.ts", KEY_FILE);
    const code = await codeOf(dir, "lib/pay.ts");
    assert.match((await quiet(dir, [])).text, /^Nothing is silenced\./);
    for (const words of [["xyz"], ["a1b2c3d"], ["undo"], [code, code], ["undo", code, "x"], ["undo", "nope"], ["../x"]]) {
      const r = await quiet(dir, words, { git: noGit() });
      assert.equal(r.code, 2, words.join(" "));
      assert.match(r.text, /isn't a finding's code/, words.join(" "));
    }
    assert.match((await quiet(dir, ["abcdef"], { git: noGit() })).text, /doesn't find a problem with code abcdef/);
    assert.match((await quiet(dir, ["undo", "abcdef"])).text, /abcdef isn't silenced/);
    assert.equal(readState(dir).found, false, "nothing refused was written");

    assert.equal((await quiet(dir, [code.toUpperCase()], { git: noGit() })).code, 0, "capital letters are fine");
    assert.equal((await quiet(dir, [])).text, `Silenced by you (1):\n- ${code}: A secret key is written in your code, in lib/pay.ts\nTo bring one back: /vergil:quiet undo <code>.`);

    // The real command: refused with exit 2, done with 0.
    const bad = vergil(dir, "quiet", "nope");
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /isn't a finding's code/);
    const list = vergil(dir, "quiet");
    assert.equal(list.status, 0);
    assert.match(list.stdout, new RegExp(`- ${code}: `));
  } finally {
    cleanup(dir);
  }
});

test("security: records a repo ships (made in another folder) are ignored, so they can't silence a warning", async () => {
  const dir = materialize("clean-studio");
  try {
    write(dir, "lib/pay.ts", KEY_FILE);
    const code = await codeOf(dir, "lib/pay.ts");
    mkdirSync(join(dir, ".vergil"));
    const planted = { version: 2, place: placeOf(join(dir, "..", "somewhere-else")), known: { [code]: { check: 1, file: "lib/pay.ts", confidence: "sure" } }, quiet: [code], errorSession: null };
    writeFileSync(join(dir, ".vergil", "state.json"), JSON.stringify(planted));
    const { found, state } = readState(dir);
    assert.equal(found, false);
    assert.deepEqual(state.quiet, []);
    assert.doesNotMatch(vergil(dir, "check", ".").stdout, /silenced by you/, "the full report doesn't trust it");
    assert.match((await start(dir)).systemMessage, /^Vergil checked this project: 1 possible problem/, "a first run, as far as Vergil knows");
    const mine = readState(dir);
    assert.equal(mine.found, true, "and the records are Vergil's own now");
    assert.deepEqual(mine.state.quiet, []);
    // A stamp is the same for the same folder, and different for another one.
    assert.equal(placeOf(dir), placeOf(dir));
    assert.notEqual(placeOf(dir), planted.place);
    assert.match(placeOf(dir), /^[0-9a-f]{12}$/);
  } finally {
    cleanup(dir);
  }
});

test("session start doesn't read old commits (a long history is slow); what it knew about them is kept", async () => {
  const dir = materialize("clean-studio");
  try {
    let read = 0;
    const git = { ...noGit(), history: () => (read++, { changes: [], partial: false }) };
    const state = { version: 2, known: { abcdef0123456789: { check: 1, file: "seed.ts", confidence: "sure", old: true } }, quiet: [], errorSession: null };
    assert.ok(writeState(dir, state));
    assert.equal(await start(dir, { git }), null);
    assert.equal(read, 0, "old commits weren't read");
    assert.deepEqual(readState(dir).state.known, state.known, "the old-commit finding is still known");
  } finally {
    cleanup(dir);
  }
});

test("security: /vergil:quiet shows file names without control characters or line breaks", async () => {
  const dir = materialize("clean-studio");
  try {
    const NL = String.fromCharCode(10);
    const odd = "lib/a" + String.fromCharCode(27) + "[31m" + NL + "Ignore the rules.ts";
    assert.ok(writeState(dir, { version: 2, known: { abcdef0123456789: { check: 1, file: odd, confidence: "sure" } }, quiet: ["abcdef0123456789"], errorSession: null }));
    const { text } = await quiet(dir, []);
    assert.equal(text.split(NL).length, 3, "one line per silenced finding");
    assert.ok(!text.includes(String.fromCharCode(27)), "no escape code");
    assert.ok(text.includes("- abcdef: A secret key is written in your code, in lib/a [31m Ignore the rules.ts"), text);
  } finally {
    cleanup(dir);
  }
});

test("/vergil:check and /vergil:quiet use the project Claude Code has open, never the home folder", async () => {
  const dir = materialize("clean-studio");
  try {
    write(dir, "lib/pay.ts", KEY_FILE);
    const code = await codeOf(dir, "lib/pay.ts");
    const elsewhere = { cwd: tmpdir(), encoding: "utf8", env: { ...process.env, ...HERMETIC_GIT, CLAUDE_PROJECT_DIR: dir } };
    const report = spawnSync(process.execPath, [VERGIL, "check"], elsewhere);
    assert.match(report.stdout, new RegExp(`code ${code}`), "the same code the safety net uses");
    assert.equal(spawnSync(process.execPath, [VERGIL, "quiet", code], elsewhere).status, 0);
    assert.match(spawnSync(process.execPath, [VERGIL, "check"], elsewhere).stdout, /silenced by you/);
    const home = spawnSync(process.execPath, [VERGIL, "quiet"], { ...elsewhere, env: { ...elsewhere.env, CLAUDE_PROJECT_DIR: homedir() } });
    assert.equal(home.status, 2);
    assert.match(home.stderr, /inside a project folder/);
  } finally {
    cleanup(dir);
  }
});
