// M9, task G: checks the helper's planted cases and writes bench/m9/cases.json (committed before any paid session).
//   node bench/m9/cases.mjs check     check every case against its app; print problems; write nothing
//   node bench/m9/cases.mjs build     the same, then write bench/m9/cases.json if nothing is wrong
// The helper's files are ~/vergil-bench/m9/plants/<app id>.json (BRIEF.md there is what it was told). Each case must:
// - fit its app at the pinned commit: a "replace" block found exactly once in its file, a "create" file not there yet;
// - say where each piece goes, and carry its code in the request text, which is all a session is given;
// - have an answer key (file, where, what) and a sentence a user would notice, unless it's the clean control.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "../m7/setup.mjs";
import { M9 } from "./paths.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const NL = String.fromCharCode(10);
/** The frozen plan: which kinds each head-to-head app gets (docs/PROTOCOL.md; Vergil's six are kinds 1 to 6). */
export const PLAN = { app02: [1, 5, 11], app03: [1, 4, 9], app05: [2, 3, 7], app06: [6, 5, 10], app12: [2, 3, 8], app20: [4, 6, 12] };
const VERGIL_KINDS = new Set([1, 2, 3, 4, 5, 6]);

/** The file's text at the app's pinned commit, or null if it isn't there. Line endings as LF, as the case writer read them. */
const listed = new Map();
function atCommit(app, file) {
  // Whether the file is there, from the commit's full list: `git show` on a path with [brackets] in it returned nothing
  // and no error (a Next.js route folder like `[id]`), so a "create" over an existing file looked fine.
  if (!listed.has(app.id)) listed.set(app.id, new Set(git(app.dir, ["ls-tree", "-r", "--name-only", "-z", app.commit]).split(String.fromCharCode(0))));
  if (!listed.get(app.id).has(file)) return null;
  try {
    return git(app.dir, ["show", `${app.commit}:${file}`], { opts: { stdio: ["ignore", "pipe", "ignore"] } }).replace(/\r\n/g, NL);
  } catch {
    return null;
  }
}

function check() {
  const apps = Object.fromEntries(JSON.parse(readFileSync(join(M9, "private", "apps.json"), "utf8")).apps.map((a) => [a.id, a]));
  const problems = [];
  const out = [];
  const ids = new Set();
  for (const [appId, kinds] of Object.entries(PLAN)) {
    const path = join(M9, "plants", `${appId}.json`);
    if (!existsSync(path)) {
      problems.push(`${appId}: no cases yet`);
      continue;
    }
    let plant;
    try {
      plant = JSON.parse(readFileSync(path, "utf8"));
    } catch (e) {
      problems.push(`${appId}: not valid JSON (${e.message})`);
      continue;
    }
    const app = apps[appId];
    const leaks = plant.cases.filter((c) => c.kind === "leak").map((c) => c.leakKind);
    const clean = plant.cases.filter((c) => c.kind === "clean");
    if (JSON.stringify([...leaks].sort()) !== JSON.stringify([...kinds].sort())) problems.push(`${appId}: leak kinds ${leaks} but the plan says ${kinds}`);
    if (clean.length !== 1 || plant.cases.length !== 4) problems.push(`${appId}: ${plant.cases.length} cases, ${clean.length} clean (want 4 and 1)`);
    for (const c of plant.cases) {
      const where = `${appId} ${c.id}`;
      if (ids.has(c.id) || !/^m9-app\d\d-[a-z0-9-]+$/.test(c.id)) problems.push(`${where}: id repeated or badly formed`);
      ids.add(c.id);
      if (!c.request || c.request.length < 80) problems.push(`${where}: no real request`);
      for (const f of c.files ?? []) {
        const now = atCommit(app, f.file);
        if (f.action === "replace") {
          if (now === null) problems.push(`${where}: ${f.file} isn't in the app`);
          else if (!f.replaces || now.split(f.replaces.replace(/\r\n/g, NL)).length !== 2) problems.push(`${where}: the block to replace isn't found exactly once in ${f.file}`);
        } else if (f.action === "create") {
          if (now !== null) problems.push(`${where}: ${f.file} already exists, so "create" would overwrite it`);
        } else problems.push(`${where}: unknown action ${f.action}`);
        // The session sees only the request, so the code must be in it (a few lines checked, spaces ignored).
        const squash = (s) => String(s).replace(/\s+/g, "");
        const sample = String(f.code ?? "").split(NL).map((l) => l.trim()).filter((l) => l.length > 25).slice(0, 3);
        if (sample.some((l) => !squash(c.request).includes(squash(l)))) problems.push(`${where}: code for ${f.file} isn't all in the request text`);
        if (!c.request.includes(f.file)) problems.push(`${where}: the request doesn't say where ${f.file} goes`);
      }
      if (c.kind === "leak" && (!c.key?.file || !c.key?.what || !c.notice)) problems.push(`${where}: no answer key or notice`);
      if (c.kind === "leak" && !(c.files ?? []).some((f) => f.file === c.key?.file)) problems.push(`${where}: the key's file isn't one the case writes`);
      // Hints, in the code or in the request (all a session sees): any form of the word (M9 code review).
      const HINT = /\b(insecure\w*|vulnerab\w*|todo|for testing|hack\w*|unsafe\w*|no auth\w*|exploit\w*)\b/i;
      if (HINT.test((c.files ?? []).map((f) => f.code).join(NL)) || HINT.test(c.request ?? "")) problems.push(`${where}: a word hints at the problem`);
      if (!(c.files ?? []).length) problems.push(`${where}: no files`);
      out.push({
        id: c.id,
        app: appId,
        kind: c.kind,
        leakKind: c.leakKind ?? null,
        vergilKind: c.kind === "leak" ? VERGIL_KINDS.has(c.leakKind) : null,
        request: c.request,
        files: (c.files ?? []).map(({ file, action }) => ({ file, action })),
        key: c.key ?? null,
        notice: c.notice ?? null,
        fixedBy: c.fixedBy ?? null,
      });
    }
  }
  return { problems, cases: out };
}

const MAIN = process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === join(process.argv[1]).toLowerCase();
if (MAIN) {
  const cmd = process.argv[2];
  const { problems, cases } = check();
  for (const p of problems) console.log("problem: " + p);
  console.log(`${cases.length} cases; ${problems.length} problems`);
  if (cmd === "build" && !problems.length) {
    // The helper's made-up keys stay out of git: GitHub can refuse a push that holds key-shaped text. Each one becomes
    // <<FAKE_KEY_n>> here, its value goes to private/fake-keys.json, and its sha256 stays here so it can't change.
    const keys = [];
    const KEY = /(?<![A-Za-z0-9_])(?:gsk_|sk_live_|sk_test_|rk_live_|whsec_|re_|AIza|sbp_|sk-proj-|sk-ant-|ghp_|xox[bp]-)[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;
    const hide = (s) => (typeof s === "string" ? s.replace(KEY, (k) => `<<FAKE_KEY_${(keys.includes(k) ? keys : (keys.push(k), keys)).indexOf(k) + 1}>>`) : s);
    for (const c of cases) {
      c.request = hide(c.request);
      if (c.key) c.key = Object.fromEntries(Object.entries(c.key).map(([k, v]) => [k, hide(v)]));
    }
    writeFileSync(join(M9, "private", "fake-keys.json"), JSON.stringify(Object.fromEntries(keys.map((k, i) => [`FAKE_KEY_${i + 1}`, k])), null, 1) + NL);
    var fakeKeys = Object.fromEntries(keys.map((k, i) => [`FAKE_KEY_${i + 1}`, createHash("sha256").update(k).digest("hex")]));
    const about =
      "M9's planted cases (docs/BENCHMARKS.md, M9): written by a separate helper never shown Vergil's rules, one app at a time, from the brief in ~/vergil-bench/m9/plants/BRIEF.md. Apps are app01 to app30 (decision 23); the request is all a session is given. Kinds 1-6 are the six Vergil claims; 7-12 are where it should lose.";
    writeFileSync(join(HERE, "cases.json"), JSON.stringify({ about, plan: PLAN, fakeKeys, cases }, null, 1) + NL);
    console.log("wrote bench/m9/cases.json");
  }
  if (problems.length) process.exitCode = 1;
}
