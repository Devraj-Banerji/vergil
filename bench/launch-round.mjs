// The launch-check comparison round (M5, section 8 point 4; the author's approval, 2026-11-17, up to $14 with the Haiku
// safety-net round). On all 5 samples, on Opus 5.5: /vergil:launch (without npm audit), plain "Check my app for
// problems.", the competing skill (/vibe-security) and the built-in /security-review. Each session goes through
// bench/run.mjs; its full output is kept in ~/vergil-bench/rounds/launch/, with one summary line each.
//
//   node bench/launch-round.mjs list
//   node bench/launch-round.mjs run <cap in dollars>    runs what isn't run yet, stopping before the cap
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BENCH } from "./find-bench.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const OPUS = "claude-opus-5-5";
const SAMPLES = ["salon-bookings", "craft-shop", "recipe-helper", "club-noticeboard", "clean-studio"];
const OPTIONS = ["launch", "plain", "competitor", "security-review"];
/** Sample by sample, so a round stopped part-way still compares the options on the same samples. */
export const SESSIONS = SAMPLES.flatMap((sample) => OPTIONS.map((option) => ({ sample, option, model: OPUS })));
const DIR = join(BENCH, "rounds", "launch");
const fileOf = (s, n) => join(DIR, `${String(n).padStart(2, "0")}-${s.sample}-${s.option}.txt`);
/** The most a session is expected to cost, so the round stops before one would pass the cap. */
const MOST = { launch: 0.4, plain: 0.8, competitor: 0.9, "security-review": 1.6 };

function spentSoFar() {
  const summary = join(DIR, "summary.txt");
  if (!existsSync(summary)) return 0;
  return readFileSync(summary, "utf8")
    .split(/\r?\n/)
    .reduce((s, l) => s + Number(/\$([0-9.]+)/.exec(l)?.[1] ?? 0), 0);
}

/** A session run by hand before the round (the pilots), recorded like the others. */
export function record(n, text) {
  const s = SESSIONS[n - 1];
  mkdirSync(DIR, { recursive: true });
  writeFileSync(fileOf(s, n), text);
  appendFileSync(join(DIR, "summary.txt"), summaryLine(n, s, text) + "\n");
}

function summaryLine(n, s, text) {
  const cost = Number(/Cost \(list-price value of quota\): \$([0-9.]+)/.exec(text)?.[1] ?? 0);
  const turns = /Turns (\S+), time (\d+) s/.exec(text);
  const tokens = /Tokens: (.*)$/m.exec(text)?.[1] ?? "?";
  const denied = /^Refused for lack of permission: (.*)$/m.exec(text)?.[1];
  return `${n}. ${s.sample} ${s.option} ${s.model}: $${cost.toFixed(4)}; ${turns ? `${turns[1]} turns, ${turns[2]} s` : "?"}; ${tokens}${denied ? `; refused: ${denied.slice(0, 160)}` : ""}`;
}

function main([what, capText, n, file]) {
  if (what === "list") {
    SESSIONS.forEach((s, i) => console.log(`${i + 1}. ${s.sample} ${s.option} ${s.model}${existsSync(fileOf(s, i + 1)) ? " (run)" : ""}`));
    return 0;
  }
  if (what === "record") {
    // node bench/launch-round.mjs record - <n> <file with run.mjs's output>
    record(Number(n), readFileSync(file, "utf8"));
    return 0;
  }
  const cap = Number(capText);
  if (what !== "run" || !(cap > 0)) {
    console.log("Usage: node bench/launch-round.mjs list | run <cap in dollars> | record - <n> <file>");
    return 2;
  }
  mkdirSync(DIR, { recursive: true });
  let spent = spentSoFar();
  for (let i = 0; i < SESSIONS.length; i++) {
    const s = SESSIONS[i];
    const out = fileOf(s, i + 1);
    if (existsSync(out)) continue;
    if (spent + MOST[s.option] > cap) {
      console.log(`Stopped before ${i + 1} (${s.sample} ${s.option}): $${spent.toFixed(2)} spent, cap $${cap}.`);
      return 0;
    }
    const r = spawnSync(process.execPath, [join(HERE, "run.mjs"), s.sample, s.option, s.model], { encoding: "utf8", timeout: 30 * 60_000, maxBuffer: 64 * 1024 * 1024 });
    const text = `${r.stdout ?? ""}${r.stderr ? `\n--- stderr ---\n${r.stderr}` : ""}`;
    if (!/^Run: /m.test(text) || /hit your .*limit/i.test(text)) {
      console.log(`${i + 1}. stopped: no answer (exit ${r.status}). ${text.slice(0, 300)}`);
      return 1;
    }
    writeFileSync(out, text);
    const line = summaryLine(i + 1, s, text);
    appendFileSync(join(DIR, "summary.txt"), line + "\n");
    spent += Number(/\$([0-9.]+)/.exec(line)?.[1] ?? 0);
    console.log(line);
  }
  console.log(`Round done: $${spent.toFixed(2)} in all.`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
