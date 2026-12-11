// M7, part C: runs a round of sessions one after the other, only after the author's approval for that round. Resumable: a
// session with a saved record is skipped. Stops at once when a usage limit cuts a session off (M4's lesson: a driver
// that went on recorded 31 empty sessions), and stops before going past `stop` dollars (130% of the approved estimate).
//   node bench/m7/round.mjs <round> list
//   node bench/m7/round.mjs <round> run --stop=<dollars>
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CASES, BENCH_DIR } from "./setup.mjs";
import { runSession, RUNS, MODELS } from "./session.mjs";

const SPLIT = JSON.parse(readFileSync(join(BENCH_DIR, "split.json"), "utf8"));
const H = MODELS.haiku;
const S = MODELS.sonnet;
const O = MODELS.opus;
const buggy = (set) => CASES.cases.filter((c) => c.kind !== "clean" && SPLIT[c.id] === set);
const clean = (set) => CASES.cases.filter((c) => c.kind === "clean" && SPLIT[c.id] === set);

/** The rounds. The pilot is from the tuning set; the held-out round runs once, after the last fix. */
function round(name) {
  const each = (cases, setups, models, reps) => cases.flatMap((c) => setups.flatMap((s) => models.flatMap((m) => Array.from({ length: reps }, (_, i) => ({ id: c.id, setup: s, model: m, rep: i + 1 })))));
  if (name === "pilot") {
    const [c] = buggy("tuning").filter((x) => x.kind === "real");
    return [...["find", "plain", "safety", "fixonly"].map((s) => ({ id: c.id, setup: s, model: S, rep: 1 })), { id: c.id, setup: "plain", model: H, rep: 1 }, { id: c.id, setup: "probe-symptom", model: H, rep: 1 }];
  }
  if (name === "tuning") return [...each(buggy("tuning"), ["find", "plain", "safety", "fixonly"], [H, S], 1), ...each(clean("tuning"), ["find", "plain"], [H, S], 1)];
  if (name === "heldout") {
    // Opus once per case (the author's decision 17, 2026-11-25: plain Opus averaged $2.30 a session on a big repo with no
    // symptom, far over the estimate). Haiku and Sonnet, the only two that can be recommended, keep 3 runs each.
    const opusOnce = (cases, setups) => each(cases, setups, [O], 1);
    return [
      ...each(buggy("heldout"), ["find", "plain", "safety", "fixonly"], [H, S], 3),
      ...opusOnce(buggy("heldout"), ["find", "plain", "safety", "fixonly"]),
      ...each(clean("heldout"), ["find", "plain", "safety"], [H, S], 3),
      ...opusOnce(clean("heldout"), ["find", "plain", "safety"]),
    ];
  }
  // M8 (VERGIL_BENCH=m8), on the new apps, all held out. The pilot: one buggy case on each setup, Sonnet, once.
  if (name === "m8-pilot") {
    const [c] = buggy("heldout");
    return ["find", "plain", "find-symptom", "plain-symptom"].map((s) => ({ id: c.id, setup: s, model: S, rep: 1 }));
  }
  if (name === "m8") {
    return [
      ...each([...buggy("heldout"), ...clean("heldout")], ["find", "plain"], [H, S], 3),
      ...each(buggy("heldout"), ["find-symptom", "plain-symptom"], [H, S], 3),
    ];
  }
  throw new Error(`unknown round "${name}"`);
}

function main([name, cmd, ...flags]) {
  const list = round(name);
  if (cmd === "list") {
    list.forEach((s, i) => console.log(`${i + 1}. ${s.id} ${s.setup} ${s.model} r${s.rep}`));
    console.log(`${list.length} sessions`);
    return 0;
  }
  if (cmd !== "run") {
    console.log("Usage: node bench/m7/round.mjs <pilot|tuning|heldout> list | run --stop=<dollars>");
    return 2;
  }
  const stop = Number((flags.find((f) => f.startsWith("--stop=")) ?? "").slice(7));
  if (!(stop > 0)) {
    console.log("Give --stop=<dollars>: the most this round may spend before it stops to ask (130% of the approved estimate).");
    return 2;
  }
  const log = join(RUNS, `_round-${name}.log`);
  mkdirSync(RUNS, { recursive: true });
  let spent = 0;
  for (const [i, s] of list.entries()) {
    const done = join(RUNS, s.id, `${s.setup}-${s.model.replace("claude-", "")}-r${s.rep}`, "record.json");
    if (existsSync(done)) {
      spent += JSON.parse(readFileSync(done, "utf8")).cost ?? 0;
      continue;
    }
    if (spent >= stop) {
      console.log(`Stopped before session ${i + 1}: $${spent.toFixed(2)} spent, the stop is $${stop}. Ask the author.`);
      return 3;
    }
    const r = runSession(s.id, s.setup, s.model, s.rep);
    spent += r.cost ?? 0;
    const line = `${new Date().toISOString()} ${i + 1}/${list.length} ${s.id} ${s.setup} ${s.model} r${s.rep}: $${(r.cost ?? 0).toFixed(3)} ${r.seconds}s${r.capHit ? " CAP" : ""}${r.limitHit ? " LIMIT" : ""} (round $${spent.toFixed(2)})`;
    appendFileSync(log, line + "\n");
    console.log(line);
    if (r.limitHit) {
      // The cut-off session is moved aside, so the round can resume with it after the limit resets.
      rmSync(join(RUNS, s.id, `${s.setup}-${s.model.replace("claude-", "")}-r${s.rep}`, "record.json"), { force: true });
      console.log("A usage limit cut this session off. Stopped; run the same command again after the reset.");
      return 4;
    }
  }
  console.log(`Round ${name} done: ${list.length} sessions, $${spent.toFixed(2)}.`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
