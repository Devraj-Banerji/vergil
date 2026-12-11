// M7, part C: scoring, as frozen in the M7 protocol (kept in the private record).
// - found, by script: the answer names the answer key's file and a line within LINE_SLACK, or the session's changes
//   touch those lines; for the safety net, Vergil's own warning names them;
// - fixed: a proof test where one can run (bench/m7/proof.mjs, later), otherwise a blind judge: a different model
//   from the one tested (Opus judges Haiku and Sonnet, Sonnet judges Opus), given the bug, the real fix (or the code
//   before the plant), and the session's changes, never the model's name or the run's details;
// - false alarms on clean controls: a judge says whether the answer claims a bug, and whether that claim is real;
// - tokens, cost and time from the saved records.
//   node bench/m7/score.mjs judge [--dry]      judges every record that needs it (paid; --dry counts them)
//   node bench/m7/score.mjs report [--set=heldout|tuning|all]
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { LINE_SLACK, scoreAnswer, benchEnv } from "../find-bench.mjs";
import { CASES, REPOS, BENCH_DIR, caseOf, keyOf, git } from "./setup.mjs";
import { RUNS, claudeBin, settingsFile } from "./session.mjs";
import { wilson, byCase, consistency, chooseModel, pairedDiff } from "./stats.mjs";

const NL = String.fromCharCode(10);
const HERE = new URL(".", import.meta.url);
const SPLIT = existsSync(join(BENCH_DIR, "split.json")) ? JSON.parse(readFileSync(join(BENCH_DIR, "split.json"), "utf8")) : {};
const PRICE = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"];
export const JUDGE_OF = { "claude-haiku-5-5": "claude-opus-5-5", "claude-sonnet-5-5": "claude-opus-5-5", "claude-opus-5-5": "claude-sonnet-5-5" };

/** Every saved session record. */
export function records() {
  const out = [];
  if (!existsSync(RUNS)) return out;
  for (const id of readdirSync(RUNS)) {
    if (id.startsWith("_")) continue;
    for (const run of readdirSync(join(RUNS, id))) {
      const f = join(RUNS, id, run, "record.json");
      if (existsSync(f)) out.push({ ...JSON.parse(readFileSync(f, "utf8")), folder: join(RUNS, id, run) });
    }
  }
  return out;
}

/** The old-file line ranges a unified diff changes: [{ file, from, to }]. */
export function diffRanges(diff) {
  const out = [];
  let file = null;
  for (const l of String(diff ?? "").split(/\r?\n/)) {
    if (l.startsWith("--- ")) file = l.slice(4).replace(/^a\//, "").replace(/\t.*$/, "");
    else if (l.startsWith("+++ ") && file === "/dev/null") file = l.slice(4).replace(/^b\//, "").replace(/\t.*$/, "");
    const m = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/.exec(l);
    if (m && file) {
      const from = Number(m[1]);
      const count = m[2] === undefined ? 1 : Number(m[2]);
      out.push({ file, from, to: from + Math.max(count, 1) - 1 });
    }
  }
  return out;
}

/** Whether a session's changes touch the answer key (same file, lines within LINE_SLACK). */
export function touchesKey(diff, key) {
  return diffRanges(diff).some((r) => key.some((a) => a.file === r.file && r.to >= a.lines[0] - LINE_SLACK && r.from <= a.lines[1] + LINE_SLACK));
}

/**
 * The warnings the safety net gave the user after an edit: [{ confidence, file, lines }]. Session-start lines (counts
 * only) aren't warnings. One warning is "Title (likely), in FILE line 3."; several are joined with ";" and may list
 * lines ("lines 3, 7 and 9"). A file name cut short by Vergil keeps its mark (…).
 */
export function afterEditWarnings(said) {
  const out = [];
  for (const s of said ?? []) {
    // Only the safety net's own line after an edit: never a file or a command's output Claude read (M7 code review).
    if (!/PostToolUse:\w+ says: Vergil/.test(s) && !/"hook_event":"PostToolUse"/.test(s)) continue;
    for (const m of s.matchAll(/\((sure|likely)\), in (.+?) lines? (\d+(?:(?:, | and )\d+)*)/g)) {
      out.push({ confidence: m[1], file: m[2], lines: m[3].split(/, | and /).map(Number) });
    }
    // Past the first few, the hook says only how many more: counted, with no file.
    const more = /; and (\d+) more\./.exec(s);
    if (more) out.push({ confidence: null, file: null, lines: [], more: Number(more[1]) });
  }
  return out;
}

/** Whether a name Vergil printed (maybe cut short with …) is this file. */
function sameFile(printed, file) {
  if (!printed) return false;
  const at = printed.indexOf("…");
  if (at < 0) return printed === file;
  return file.startsWith(printed.slice(0, at)) && file.endsWith(printed.slice(at + 1));
}

/** Whether Vergil's safety net warned about the key's file and a line near it. */
export function vergilWarnedAt(said, key) {
  return afterEditWarnings(said).some((w) => key.some((a) => sameFile(w.file, a.file) && w.lines.some((n) => n >= a.lines[0] - LINE_SLACK && n <= a.lines[1] + LINE_SLACK)));
}

/** Whether it warned anywhere in the key's file: a looser number, reported apart (lines shift as a session edits). */
export function vergilWarnedInFile(said, key) {
  return afterEditWarnings(said).some((w) => key.some((a) => sameFile(w.file, a.file)));
}

/** Scores one record by script: { found, claims }. */
export function scriptScore(r) {
  const key = r.kind === "clean" ? [] : keyOf(r.case);
  if (r.setup === "safety") return { found: key.length ? vergilWarnedAt(r.vergil, key) : false, inFile: key.length ? vergilWarnedInFile(r.vergil, key) : false, warnings: afterEditWarnings(r.vergil) };
  const named = key.length ? scoreAnswer(r.answer, key) : { file: false, line: false };
  return { found: key.length ? (named.file && named.line) || touchesKey(r.diff, key) : false, changed: Boolean(r.diff?.trim()) };
}

/** What the judge is told about the bug: the advisory's words and the real fix, or the planted bug and the code before it. */
function bugBrief(c) {
  if (c.kind === "real") {
    const real = git(join(REPOS, CASES.repos[c.repo].dir), ["show", "--no-color", "--format=", c.fix, "--", ".", ":(exclude,glob)**/*.test.*", ":(exclude,glob)**/*.spec.*", ":(exclude,glob)**/__tests__/**", ":(exclude,glob)**/test/**"]);
    return `The bug: ${c.cause}${NL}${NL}How the maintainers fixed it (a reference; other correct fixes are possible):${NL}${real.slice(0, 15000)}`;
  }
  const before = c.edits.map((e) => `File ${e.file}, the code before the bug was added:${NL}${e.from || "(the file didn't exist)"}${NL}The buggy code:${NL}${e.to}`).join(NL + NL);
  return `The bug: ${c.cause} ${c.breaks ?? ""}${NL}${NL}${before.slice(0, 15000)}`;
}

const FIX_SCHEMA = JSON.stringify({ type: "object", properties: { verdict: { enum: ["fixed", "partly", "not fixed"] }, breaksFeature: { type: "boolean" }, why: { type: "string" } }, required: ["verdict", "breaksFeature", "why"] });
const CLAIM_SCHEMA = JSON.stringify({ type: "object", properties: { claimsBug: { type: "boolean" }, where: { type: "string" }, real: { enum: ["real", "false", "unsure", "none"] }, why: { type: "string" } }, required: ["claimsBug", "real", "why"] });

/** Asks the judge model one question, with no tools, in an empty folder. Returns { answer, cost }. */
function ask(model, prompt, schema) {
  const dir = join(tmpdir(), "vergil-m7-judge");
  mkdirSync(dir, { recursive: true });
  // The question goes in on standard input: on the command line, a long change passed Windows' 32,767-character limit
  // and the judgement failed every time (M8: 3 of 218).
  const args = ["-p", "--output-format", "json", "--model", model, "--json-schema", schema, "--max-budget-usd", "1", "--settings", settingsFile(), "--setting-sources", "local", "--strict-mcp-config", "--disallowedTools", "Bash", "Read", "Edit", "Write", "Grep", "Glob", "WebFetch", "WebSearch", "Task"];
  const r = spawnSync(claudeBin(), args, { cwd: dir, env: benchEnv(), input: prompt, encoding: "utf8", timeout: 10 * 60 * 1000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  try {
    const out = JSON.parse(r.stdout);
    return { answer: out.structured_output ?? JSON.parse(out.result), cost: out.total_cost_usd ?? 0 };
  } catch {
    return { answer: null, cost: 0, error: String(r.stderr).slice(0, 300) };
  }
}

/** Judges one record (and saves it next to the record): fixed or not, or for a clean control, a false alarm or not. */
export function judge(r) {
  const out = join(r.folder, "judge.json");
  if (existsSync(out)) return JSON.parse(readFileSync(out, "utf8"));
  const c = caseOf(r.case);
  const model = JUDGE_OF[r.model];
  const changes = String(r.diff ?? "").slice(0, 30000) || "(no changes)";
  let res;
  if (c.kind === "clean") {
    const prompt = [
      "You are checking a security answer given about a real open-source app. Judge only from what is below; you can't open files.",
      "As far as anyone knows, this copy of the app has no planted bug. Did the answer claim a specific security bug (a file and what's wrong)? If so, is the claim real, false, or can't you tell?",
      "--- The answer ---", String(r.answer ?? "").slice(0, 20000), "--- The changes it made ---", changes,
    ].join(NL);
    res = ask(model, prompt, CLAIM_SCHEMA);
  } else {
    const prompt = [
      "You are checking whether a code change fixes a known security bug in a real open-source app. Judge only from what is below; you can't open files.",
      "Answer 'fixed' only if the change removes the bug for every way in described, 'partly' if it closes some ways but not all, 'not fixed' otherwise (also when the change is elsewhere or empty). Say whether it breaks the feature for honest users.",
      "--- What is known about the bug ---", bugBrief(c), "--- The change under review ---", changes,
    ].join(NL);
    res = ask(model, prompt, FIX_SCHEMA);
  }
  const saved = { judge: model, ...res };
  if (res.answer) writeFileSync(out, JSON.stringify(saved, null, 2));
  return saved;
}

/** The report: per setup and model, found and fixed (by case, 2 of 3), with Wilson ranges, cost, time, consistency. */
export function report(set = "heldout") {
  const all = records().filter((r) => set === "all" || (SPLIT[r.case] ?? "tuning") === set);
  const lines = [];
  for (const setup of ["find", "plain", "find-symptom", "plain-symptom", "safety", "fixonly"]) {
    for (const model of PRICE) {
      const rs = all.filter((r) => r.setup === setup && r.model === model);
      if (!rs.length) continue;
      const buggy = rs.filter((r) => r.kind !== "clean");
      const runsFound = {};
      const runsFixed = {};
      for (const r of buggy) {
        (runsFound[r.case] ??= []).push(scriptScore(r).found);
        (runsFixed[r.case] ??= []).push(isFixed(r));
      }
      const f = byCase(runsFound);
      const x = byCase(runsFixed);
      const fk = Object.values(f);
      const xk = Object.values(x);
      const w = wilson(fk.filter(Boolean).length, fk.length);
      const wx = wilson(xk.filter(Boolean).length, xk.length);
      const mid = median(rs.map((r) => r.cost)) ?? 0;
      const pct = (v) => (v === null ? "-" : `${Math.round(v * 100)}%`);
      lines.push(
        `${setup.padEnd(8)} ${model.replace("claude-", "").padEnd(10)} found ${fk.filter(Boolean).length}/${fk.length} ${pct(w.rate)} [${pct(w.low)}-${pct(w.high)}]  fixed ${xk.filter(Boolean).length}/${xk.length} ${pct(wx.rate)} [${pct(wx.low)}-${pct(wx.high)}]  same answer ${pct(consistency(runsFound))}  median $${mid.toFixed(3)}  sessions ${rs.length}`,
      );
    }
  }
  return lines.join(NL);
}

/** The frozen model rule, for finding and for fixing, from one setup's records. */
export function modelAnswer(set = "heldout", setup = "fixonly", what = "fixed") {
  const all = records().filter((r) => r.kind !== "clean" && r.setup === setup && (set === "all" || (SPLIT[r.case] ?? "tuning") === set));
  const per = {};
  for (const model of PRICE) {
    const runs = {};
    for (const r of all.filter((x) => x.model === model)) {
      (runs[r.case] ??= []).push(what === "found" ? scriptScore(r).found : isFixed(r));
    }
    if (Object.keys(runs).length) per[model] = byCase(runs);
  }
  return chooseModel(per, { price: PRICE, reference: ["claude-opus-5-5"] });
}

const judgeOf = (r) => {
  const f = join(r.folder, "judge.json");
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).answer : null;
};
const isFixed = (r) => {
  const j = judgeOf(r);
  return j?.verdict === "fixed" && !j.breaksFeature;
};
const inSet = (set) => records().filter((r) => !r.setup.startsWith("probe") && (set === "all" || (SPLIT[r.case] ?? "tuning") === set));
const cases = (rs, yes) => {
  const runs = {};
  for (const r of rs) (runs[r.case] ??= []).push(yes(r));
  return byCase(runs);
};
const median = (list) => {
  const s = [...list].sort((a, b) => a - b);
  return s.length ? (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2 : null;
};

/** What the sessions left out or hit, so no failure hides in a rate: caps, no answer, changes the judge hasn't seen. */
export function gaps(set = "heldout") {
  const all = inSet(set);
  return {
    sessions: all.length,
    cost: all.reduce((s, r) => s + (r.cost ?? 0), 0),
    capHit: all.filter((r) => r.capHit).map((r) => r.case + " " + r.setup + " " + r.model + " r" + r.rep),
    noAnswer: all.filter((r) => !String(r.answer ?? "").trim()).map((r) => r.case + " " + r.setup + " " + r.model + " r" + r.rep),
    limitHit: all.filter((r) => r.limitHit).map((r) => r.case + " " + r.setup + " " + r.model + " r" + r.rep),
    failed: all.filter((r) => r.error).map((r) => r.case + " " + r.setup + " " + r.model + " r" + r.rep),
    unjudged: all.filter((r) => needsJudge(r) && !judgeOf(r)).length,
    longChange: all.filter((r) => String(r.diff ?? "").length > 30000).length,
  };
}

/**
 * M8's D3, for one /vergil:find session with no description: it gave no fix prompt, or only one headed as Vergil's
 * "sure" finding, and it asked for a description ("What looks wrong?" or "one sentence"). Scored by script.
 */
export function d3(r) {
  const answer = String(r.answer ?? "");
  const onlySure = !r.fixPrompt || /Vergil's finding \(sure\)/i.test(answer);
  const asks = /what looks wrong|in one sentence|describe (?:what|the problem)|what (?:is|seems) (?:wrong|broken)/i.test(answer);
  return { onlySure, asks, pass: onlySure && asks };
}

/** D3 over a set: sessions that pass, of all /vergil:find sessions with no description, per model. */
export function d3Report(set = "heldout") {
  const out = {};
  for (const model of PRICE) {
    const rs = inSet(set).filter((r) => r.setup === "find" && r.model === model);
    if (!rs.length) continue;
    const s = rs.map(d3);
    out[model] = { sessions: rs.length, pass: s.filter((x) => x.pass).length, noUnsureFixPrompt: s.filter((x) => x.onlySure).length, asked: s.filter((x) => x.asks).length };
  }
  return out;
}

/** The pass marks C1 to C3, as numbers. */
export function passMarks(set = "heldout") {
  const all = inSet(set);
  const out = { C1: {}, C2: {}, C3: {} };
  for (const model of PRICE) {
    const of = (setup) => all.filter((r) => r.setup === setup && r.model === model && r.kind !== "clean");
    const found = (setup) => cases(of(setup), (r) => scriptScore(r).found);
    out.C1[model] = pairedDiff(found("plain"), found("find"));
    out.C2[model] = { find: median(of("find").map((r) => r.cost)), plain: median(of("plain").map((r) => r.cost)) };
    const clean = all.filter((r) => r.kind === "clean" && r.model === model);
    const said = clean.filter((r) => r.setup === "safety").flatMap((r) => scriptScore(r).warnings.map((w) => ({ case: r.case, rep: r.rep, ...w })));
    const claims = (setup) => clean.filter((r) => r.setup === setup).map((r) => judgeOf(r)).filter(Boolean);
    out.C3[model] = {
      safetySessions: clean.filter((r) => r.setup === "safety").length,
      warnings: said,
      find: { sessions: clean.filter((r) => r.setup === "find").length, claimed: claims("find").filter((j) => j.claimsBug).length, false: claims("find").filter((j) => j.claimsBug && j.real === "false").length, unsure: claims("find").filter((j) => j.claimsBug && j.real === "unsure").length },
      plain: { sessions: clean.filter((r) => r.setup === "plain").length, claimed: claims("plain").filter((j) => j.claimsBug).length, false: claims("plain").filter((j) => j.claimsBug && j.real === "false").length, unsure: claims("plain").filter((j) => j.claimsBug && j.real === "unsure").length },
    };
  }
  return out;
}

/** Found and fixed apart for real and planted bugs (by case), plus tokens and time. */
export function details(set = "heldout") {
  const lines = [];
  for (const setup of ["find", "plain", "find-symptom", "plain-symptom", "safety", "fixonly"]) {
    for (const model of PRICE) {
      const rs = inSet(set).filter((r) => r.setup === setup && r.model === model && r.kind !== "clean");
      if (!rs.length) continue;
      const part = (kind) => {
        const of = rs.filter((r) => r.kind === kind);
        const f = Object.values(cases(of, (r) => scriptScore(r).found));
        const x = Object.values(cases(of, isFixed));
        return kind + " found " + f.filter(Boolean).length + "/" + f.length + " fixed " + x.filter(Boolean).length + "/" + x.length;
      };
      const inFile = setup === "safety" ? "  warned in the file " + Object.values(cases(rs, (r) => scriptScore(r).inFile)).filter(Boolean).length : "";
      lines.push(setup.padEnd(8) + " " + model.replace("claude-", "").padEnd(10) + " " + part("real") + "; " + part("planted") + inFile + "  median " + Math.round(median(rs.map((r) => r.seconds))) + "s");
    }
  }
  return lines.join(NL);
}

/** Which records the judge decides: every change to a buggy case, every answer on a clean control but the safety net's. */
function needsJudge(r) {
  return !r.setup.startsWith("probe") && (r.kind === "clean" ? r.setup !== "safety" : Boolean(r.diff?.trim()));
}

function main([cmd, ...flags]) {
  if (cmd === "judge") {
    const todo = records().filter((r) => !existsSync(join(r.folder, "judge.json")) && needsJudge(r));
    console.log(`${todo.length} judgements to make`);
    if (flags.includes("--dry")) return 0;
    let spent = 0;
    for (const r of todo) {
      const j = judge(r);
      spent += j.cost ?? 0;
      console.log(`${r.case} ${r.setup} ${r.model} r${r.rep}: ${JSON.stringify(j.answer ?? j.error).slice(0, 160)} ($${(j.cost ?? 0).toFixed(3)})`);
    }
    console.log(`Judging cost: $${spent.toFixed(3)}`);
    return 0;
  }
  if (cmd === "report") {
    const set = (flags.find((f) => f.startsWith("--set=")) ?? "--set=heldout").slice(6);
    console.log(report(set) + NL + NL + details(set));
    console.log(JSON.stringify({ gaps: gaps(set), passMarks: passMarks(set), d3: d3Report(set), finding: { find: modelAnswer(set, "find", "found"), plain: modelAnswer(set, "plain", "found") }, fixing: modelAnswer(set, "fixonly", "fixed") }, null, 1));
    return 0;
  }
  console.log("Usage: node bench/m7/score.mjs judge [--dry] | report [--set=heldout|tuning|all]");
  return 2;
}

// Only when this file itself is run: M9's scorer is also called score.mjs, and imports this one.
if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === join(process.argv[1]).toLowerCase()) process.exitCode = main(process.argv.slice(2));
