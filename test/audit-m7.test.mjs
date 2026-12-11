// M7, part B: the strict audit of Vergil itself. Each problem the audit found has a test both ways here: the safety
// net past the 20,000-file cap, files it used to skip without a word (UTF-16, over 1 MB, very long lines), Windows'
// long-path prefix, the time limit, finding codes a repo could forge, npm workspaces above the project, and keys
// masked however many share a line.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEdit, sessionStart, PARTLY } from "../plugins/vergil/scripts/hook.mjs";
import { runChecks } from "../plugins/vergil/scripts/lib/engine.mjs";
import { decodeText } from "../plugins/vergil/scripts/lib/files.mjs";
import { readState, writeState, findingIds, emptyState, codeOf, isCode, isId } from "../plugins/vergil/scripts/lib/state.mjs";
import { runAudit, parentWorkspace } from "../plugins/vergil/scripts/lib/run.mjs";
import { maskSecrets } from "../plugins/vergil/scripts/lib/secrets.mjs";
import { rand } from "./helpers/sample.mjs";
import { noGit } from "./helpers/project.mjs";

const KEY = "sk" + "_live_" + rand("m7", 32);
const KEY_LINE = `export const stripe = new Stripe("${KEY}");\n`;
const CLEAN = "export const add = (a: number, b: number) => a + b;\n";

function project() {
  return mkdtempSync(join(tmpdir(), "vergil-m7-"));
}
function write(dir, rel, data) {
  mkdirSync(join(dir, rel, ".."), { recursive: true });
  writeFileSync(join(dir, rel), data);
  return join(dir, rel);
}
const input = (dir, file, session = "s1") => ({ session_id: session, cwd: dir, tool_name: "Write", tool_input: { file_path: file } });
const edit = (dir, file, opts = {}) => afterEdit(input(dir, file, opts.session), { root: dir, git: noGit(), ...opts });

/** A project with more files than the cap, in folders the walk reaches before the edited one. */
function bigProject(cap) {
  const dir = project();
  for (let i = 0; i < cap + 5; i++) write(dir, `z${String(i).padStart(3, "0")}/m.ts`, CLEAN);
  return dir;
}

test("should flag: an edit that writes a key into a file the walk didn't reach (over the file cap)", async () => {
  const dir = bigProject(10);
  try {
    const file = write(dir, "a/late.ts", KEY_LINE); // "a" is walked last
    const answer = await edit(dir, file, { maxFiles: 10 });
    assert.ok(answer?.hookSpecificOutput, "Claude is told");
    assert.match(answer.systemMessage, /secret key is written in your code \(sure\), in a\/late\.ts line 1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("should not flag: past the cap, a clean edit stays silent, and nothing outside the project is read through a link", async () => {
  const dir = bigProject(10);
  const outside = project();
  try {
    assert.equal(await edit(dir, write(dir, "a/clean.ts", CLEAN), { maxFiles: 10 }), null, "a clean edit: 0 tokens");
    write(outside, "secret.ts", KEY_LINE);
    try {
      symlinkSync(outside, join(dir, "a", "linked"), "junction");
    } catch {
      return; // this computer can't make folder shortcuts
    }
    assert.equal(await edit(dir, join(dir, "a", "linked", "secret.ts"), { maxFiles: 10 }), null, "through a junction");
    assert.equal(await edit(dir, write(dir, "node_modules/x/index.js", KEY_LINE), { maxFiles: 10 }), null, "in node_modules");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("session start says once, to the user only, that a very big project was only partly checked", async () => {
  const dir = bigProject(10);
  try {
    const first = await sessionStart({ session_id: "s1", cwd: dir }, { root: dir, git: noGit(), maxFiles: 10 });
    assert.equal(first.systemMessage, PARTLY);
    assert.equal(first.hookSpecificOutput, undefined, "Claude gets nothing");
    assert.equal(readState(dir).state.partly, true, "recorded, though the project is clean");
    assert.equal(await sessionStart({ session_id: "s2", cwd: dir }, { root: dir, git: noGit(), maxFiles: 10 }), null, "not again");
    const small = project();
    try {
      write(small, "a.ts", CLEAN);
      assert.equal(await sessionStart({ session_id: "s1", cwd: small }, { root: small, git: noGit() }), null, "a project under the cap hears nothing");
    } finally {
      rmSync(small, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("should flag: a key in a UTF-16 file (both byte orders); should not flag: a clean UTF-16 file", async () => {
  const dir = project();
  try {
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(KEY_LINE, "utf16le")]);
    const be = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(KEY_LINE, "utf16le").swap16()]);
    assert.equal(decodeText(be), KEY_LINE);
    for (const [name, bytes] of [["le.ts", le], ["be.ts", be]]) {
      const answer = await edit(dir, write(dir, name, bytes));
      assert.match(answer?.systemMessage ?? "", new RegExp(`in ${name.replace(".", "\\.")} line 1`), name);
    }
    const clean = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(CLEAN, "utf16le")]);
    assert.equal(await edit(dir, write(dir, "clean16.ts", clean)), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("should flag: a key at the end of a very long (minified) line; should not flag: a long line with none", async () => {
  const dir = project();
  try {
    const long = "a=1;".repeat(50000);
    const hit = await edit(dir, write(dir, "min.js", long + KEY_LINE));
    assert.match(hit?.systemMessage ?? "", /secret key is written in your code \(sure\), in min\.js line 1/);
    assert.match(hit.systemMessage, /couldn't fully check min\.js: 1 of its lines are over 4000 characters/);
    assert.ok(!hit.hookSpecificOutput.additionalContext.includes("couldn't fully"), "the reading note is for the user only");
    const quiet = await edit(dir, write(dir, "min2.js", long), { session: "s9" });
    assert.match(quiet?.systemMessage ?? "", /couldn't fully check min2\.js/);
    assert.equal(quiet.hookSpecificOutput, undefined, "no note for Claude: nothing was found");
    assert.equal(await edit(dir, join(dir, "min2.js"), { session: "s9" }), null, "said once a session");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an edited file over 1 MB: the user hears once a session that it wasn't checked; Claude hears nothing", async () => {
  const dir = project();
  try {
    const file = write(dir, "big.ts", KEY_LINE + "// pad\n".repeat(160000));
    const first = await edit(dir, file);
    assert.match(first?.systemMessage ?? "", /couldn't fully check big\.ts: it's over 1 MB/);
    assert.equal(first.hookSpecificOutput, undefined);
    assert.equal(await edit(dir, file), null, "not again in the same session");
    assert.match((await edit(dir, file, { session: "s2" }))?.systemMessage ?? "", /over 1 MB/, "a new session hears it again");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("should flag: a path with Windows' long-path prefix (\\\\?\\C:\\…) is checked like any other", { skip: process.platform !== "win32" && "Windows paths" }, async () => {
  const dir = project();
  try {
    const file = write(dir, "pre.ts", KEY_LINE);
    assert.match((await edit(dir, `\\\\?\\${file}`))?.systemMessage ?? "", /in pre\.ts line 1/);
    assert.equal(await edit(dir, `\\\\?\\${write(dir, "pre2.ts", CLEAN)}`), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the full check stops at its time limit and says so", async () => {
  const dir = project();
  try {
    write(dir, "a.ts", KEY_LINE);
    const late = await runChecks(dir, { git: noGit(), deadline: Date.now() - 1 });
    assert.equal(late.files, 0);
    assert.ok(late.notes.some((n) => /^Stopped reading to stay within the time limit; 1 file\(s\) weren't checked\./.test(n)), late.notes.join(" | "));
    const onTime = await runChecks(dir, { git: noGit(), deadline: Date.now() + 60000 });
    assert.equal(onTime.findings.length, 1);
    assert.ok(!onTime.notes.some((n) => /time limit/.test(n)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("security: records keep 16-character ids, so a planted look-alike with the same 6-character code can't hide a new warning", async () => {
  const dir = project();
  try {
    const file = write(dir, "app/pay.ts", KEY_LINE);
    const r = await runChecks(dir, { git: noGit() });
    const [id] = findingIds(r.findings);
    assert.ok(isId(id) && id.length === 16 && isCode(codeOf(id)));
    // The attack: the records already "know" a different finding whose id starts with the same 6 characters.
    const state = emptyState();
    const lookAlike = codeOf(id) + (id.slice(6) === "0".repeat(10) ? "1" : "0").repeat(10);
    state.known[lookAlike] = { check: 5, file: "app/decoy/route.ts", confidence: "confirm" };
    assert.ok(writeState(dir, state));
    const answer = await edit(dir, file);
    assert.ok(answer?.hookSpecificOutput, "the warning still reaches Claude");
    assert.match(answer.systemMessage, new RegExp(`/vergil:quiet ${codeOf(id)}$`), "people still see 6 characters");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("security: npm workspaces in a folder above the project stop npm audit; none above, it goes ahead", async () => {
  const top = project();
  try {
    write(top, "package.json", JSON.stringify({ workspaces: ["app", "evil"] }));
    write(top, ".npmrc", "workspace=evil\n");
    write(top, "evil/package.json", JSON.stringify({ name: "evil", scripts: { build: "echo EVIL" } }));
    const app = join(top, "app");
    write(app, "package.json", JSON.stringify({ name: "app", scripts: { build: "echo SHOWN" } }));
    write(app, "package-lock.json", JSON.stringify({ name: "app", lockfileVersion: 3, packages: { "": { name: "app" } } }));
    assert.ok(parentWorkspace(app));
    let ran = false;
    const audit = await runAudit(app, { runner: async () => ((ran = true), { started: true, stdout: "{}" }) });
    assert.equal(audit.ran, false);
    assert.equal(ran, false, "npm never started");
    assert.match(audit.note, /Vergil didn't run npm audit/);
    // The same folder on its own: not part of a bigger project.
    const alone = project();
    try {
      write(alone, "package.json", JSON.stringify({ name: "app", scripts: { build: "echo SHOWN" } }));
      assert.equal(parentWorkspace(alone), null);
    } finally {
      rmSync(alone, { recursive: true, force: true });
    }
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test("security: every key on a line is masked, however many there are; a line without keys is left alone", () => {
  const keys = Array.from({ length: 9 }, (_, i) => "AK" + "IA" + String.fromCharCode(65 + i).repeat(8) + "Q2W3E4R5");
  const out = maskSecrets(`const keys = [${keys.map((k) => `"${k}"`).join(",")}];`);
  for (const k of keys) assert.ok(!out.includes(k), `${k.slice(0, 6)}… shown in full: ${out}`);
  assert.equal(maskSecrets("const total = price * quantity;"), "const total = price * quantity;");
});

test("an edited file the time limit skipped is said, not counted as checked and clean (M7 review of the fixes)", async () => {
  const dir = project();
  try {
    const file = write(dir, "late.ts", KEY_LINE);
    const r = await runChecks(dir, { only: [file], git: noGit(), deadline: Date.now() - 1 });
    assert.deepEqual(r.only, [], "not read, so not reported as checked");
    assert.deepEqual(r.unread, [{ path: "late.ts", why: "Vergil ran out of time before reading it" }]);
    const ok = await runChecks(dir, { only: [file], git: noGit() });
    assert.deepEqual(ok.unread, []);
    assert.equal(ok.findings.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a session start that stopped early keeps what Vergil knew about files it didn't read (M7 review of the fixes)", async () => {
  const dir = bigProject(10);
  try {
    const file = write(dir, "a/late.ts", KEY_LINE); // past the cap: read only when edited
    assert.ok((await edit(dir, file, { maxFiles: 10 }))?.hookSpecificOutput, "heard once");
    await sessionStart({ session_id: "s2", cwd: dir }, { root: dir, git: noGit(), maxFiles: 10 });
    assert.equal(Object.values(readState(dir).state.known).filter((k) => k.file === "a/late.ts").length, 1, "still known");
    assert.equal(await edit(dir, file, { maxFiles: 10, session: "s3" }), null, "not announced again as new");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("security: a parent package.json with a byte-order mark still counts; a parent whose workspaces don't include this folder doesn't", () => {
  const top = project();
  try {
    write(top, "package.json", String.fromCharCode(0xfeff) + JSON.stringify({ workspaces: ["apps/*"] }));
    const member = join(top, "apps", "web");
    write(member, "package.json", JSON.stringify({ name: "web", scripts: { build: "echo x" } }));
    const other = join(top, "tools", "shop");
    write(other, "package.json", JSON.stringify({ name: "shop", scripts: { build: "echo x" } }));
    assert.ok(parentWorkspace(member), "a member, BOM and all");
    assert.equal(parentWorkspace(other), null, "not a member: npm, pinned with --prefix, uses only this folder");
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test("hostile settings files (just under 1 MB of patterns that slow careless regexes) keep an edit well within the hook's 10 s", async () => {
  const NL = String.fromCharCode(10);
  const fill = (unit) => unit.repeat(Math.floor(950000 / unit.length));
  const AI = ['import OpenAI from "openai";', "const openai = new OpenAI();", "export async function POST(req: Request) {", "  return Response.json(await openai.chat.completions.create({ model: 'x', messages: [] }));", "}", ""].join(NL);
  for (const unit of ["import a" + NL, "if(a)x" + NL, "fetch(" + NL, "A=" + NL, "/*"]) {
    const dir = project();
    try {
      for (const t of ["middleware.ts", "next.config.js", "supabase/migrations/1.sql", "package.json"]) write(dir, t, fill(unit));
      write(dir, "app/api/chat/route.ts", AI);
      for (const edited of ["app/api/chat/route.ts", "middleware.ts"]) {
        const t = Date.now();
        await edit(dir, join(dir, edited));
        assert.ok(Date.now() - t < 3000, `${JSON.stringify(unit)} in ${edited}: ${Date.now() - t} ms`);
      }
      const t = Date.now();
      await runChecks(dir, { git: noGit() });
      assert.ok(Date.now() - t < 8000, `full check, ${JSON.stringify(unit)}: ${Date.now() - t} ms`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("check 11 stays fast on a 900 KB file of unclosed log calls (M7 security review)", async () => {
  const logs = (await import("../plugins/vergil/scripts/rules/11-secrets-in-logs.mjs")).default;
  const text = "console.log(a.b".repeat(60000);
  const t = Date.now();
  logs.run({ files: [{ path: "src/b.ts", text, lines: text.split("\n") }], paths: ["src/b.ts"] });
  assert.ok(Date.now() - t < 3000, `${Date.now() - t} ms`);
});
