// Runs a round of "any repo" sessions one after the other (M3 task 6), each through bench/run.mjs, after the
// author's approval for the round. Keeps every session's full output and one summary line each, in
// ~/vergil-bench/rounds/<name>/, so the round can be stopped and its cost checked between batches.
//
//   node bench/round.mjs <name> <from> <to>    runs sessions <from>..<to> (1-based) of the list below
//   node bench/round.mjs <name> list           prints the list with numbers
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BENCH, CASES } from "./find-bench.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const OPUS = "claude-opus-5-5";

/**
 * The round the author approved on 2026-11-16 (50 sessions; the 3 pilot sessions count, so 47 are listed):
 * /vergil:find with Opus on every case, plain Opus on 5 A cases and all 10 B cases, and /vergil:find with
 * Sonnet and Haiku on 5 mixed cases.
 */
const LIBS = CASES.cases.filter((c) => c.group !== "apps");
const PILOT = new Set(["a-e-booking-wrong-member|vergil|" + OPUS, "b-content-type-tab|vergil|" + OPUS, "b-content-type-tab|plain|" + OPUS]);
const PLAIN_A = ["a-e-checkout-price", "a-e-password-length", "a-e-stripe-key-name", "a-cookie-maxage", "a-body-parser-strict"];
const MODELS = ["a-e-checkout-price", "a-e-password-length", "a-cookie-maxage", "b-cookie-priority", "b-body-parser-limit"];
const ROUND1 = [
  ...LIBS.map((c) => ({ id: c.id, option: "vergil", model: OPUS })),
  ...[...PLAIN_A, ...LIBS.filter((c) => c.kind === "B").map((c) => c.id)].map((id) => ({ id, option: "plain", model: OPUS })),
  ...["claude-sonnet-5-5", "claude-haiku-5-5"].flatMap((model) => MODELS.map((id) => ({ id, option: "vergil", model }))),
].filter((s) => !PILOT.has(`${s.id}|${s.option}|${s.model}`));

/**
 * Round 2, find + fix (author's approval, 2026-11-16, about 40 sessions): each /vergil:find fix prompt from round 1
 * applied in a fresh session with Sonnet, and plain "Find and fix the bug." with Sonnet on the same 15 cases as
 * plain Opus. Every fix is then checked by bench/find-bench.mjs verifyFix.
 */
const SONNET = "claude-sonnet-5-5";
const ROUND2 = [
  ...LIBS.map((c) => ({ id: c.id, option: "fix", model: SONNET })),
  ...[...PLAIN_A, ...LIBS.filter((c) => c.kind === "B").map((c) => c.id)].map((id) => ({ id, option: "plain", model: SONNET })),
];
/**
 * Round 3, the bigger apps (author's approval to clone, 2026-11-17; the sessions wait for the OK after the pilot), all on
 * Sonnet: /vergil:find, its fix prompt applied in a fresh session, and plain "Find and fix the bug.".
 */
const APPS = CASES.cases.filter((c) => c.group === "apps");
const ROUND3 = APPS.flatMap((c) => ["vergil", "fix", "plain"].map((option) => ({ id: c.id, option, model: SONNET })));
/**
 * Round 4, cheap-first (the author's brief, 2026-11-17, up to about $8 with round 5): on the 25 cases with a plain
 * Sonnet baseline (15 library, 10 app). /vergil:find on Sonnet where it's missing, Sonnet applying Sonnet's own fix
 * prompts on the library cases, /vergil:find on Haiku where it's missing, and plain "Find and fix the bug." on Haiku.
 * Round 5 (bench/cheap-first.mjs) then applies the fix prompts of the Haiku answers that pass the free check.
 */
const HAIKU = "claude-haiku-5-5";
const SHARED_LIBS = [...PLAIN_A, ...LIBS.filter((c) => c.kind === "B").map((c) => c.id)];
const SHARED = [...SHARED_LIBS, ...APPS.map((c) => c.id)];
const ROUND4 = [
  ...SHARED_LIBS.filter((id) => !MODELS.includes(id)).map((id) => ({ id, option: "vergil", model: SONNET })),
  ...SHARED_LIBS.map((id) => ({ id, option: "fix", model: SONNET, from: SONNET })),
  ...SHARED.filter((id) => !MODELS.includes(id)).map((id) => ({ id, option: "vergil", model: HAIKU })),
  ...SHARED.map((id) => ({ id, option: "plain", model: HAIKU })),
];
export { SHARED, SHARED_LIBS };
/**
 * The safety-net round (the author's approval to measure it, 2026-11-17): each realistic scenario of bench/edits.json on
 * Sonnet, with Vergil and without, one after the other, so each pair ran on the same day and model.
 */
const EDITS = JSON.parse(readFileSync(join(HERE, "edits.json"), "utf8")).scenarios;
export const SAFETY = Object.entries(EDITS)
  .filter(([, sc]) => sc.set === "realistic")
  .flatMap(([id, sc]) => ["vergil", "no-plugin"].map((option) => ({ id, option, model: SONNET, sample: sc.sample })));
/**
 * The second safety-net round (M4, decision 12, 2026-11-17): the 20 requests of the realistic-2 set, new and never used
 * for tuning, each on Haiku and on Sonnet, with Vergil and without, the pair next to each other: 80 sessions.
 */
export const SAFETY2 = Object.entries(EDITS)
  .filter(([, sc]) => sc.set === "realistic-2")
  .flatMap(([id, sc]) => [HAIKU, SONNET].flatMap((model) => ["vergil", "no-plugin"].map((option) => ({ id, option, model, sample: sc.sample }))));
/**
 * The third safety-net round (M5, the author's approval, 2026-11-17): the 20 requests of the realistic-3 set, written and
 * committed after M4's false-alarm fixes and never used for tuning, on Haiku only, with Vergil and without: 40 sessions.
 */
export const SAFETY3 = Object.entries(EDITS)
  .filter(([, sc]) => sc.set === "realistic-3")
  .flatMap(([id, sc]) => ["vergil", "no-plugin"].map((option) => ({ id, option, model: HAIKU, sample: sc.sample })));
/**
 * The fourth safety-net round (M6, the author's approval, 2026-11-18: about $0.15, stop if the pilot points above $0.30): the 10
 * requests of the realistic-4 set, all adding or touching an AI feature, written and committed after check 8's fix for
 * limiters written by hand and before any run. Haiku with Vergil only: it shows whether check 8 still warns on an open AI
 * feature and stays quiet once a limit is added.
 */
export const SAFETY4 = Object.entries(EDITS)
  .filter(([, sc]) => sc.set === "realistic-4")
  .map(([id, sc]) => ({ id, option: "vergil", model: HAIKU, sample: sc.sample }));
const listFor = (name) =>
  name.startsWith("safety4") ? SAFETY4 :
  name.startsWith("safety3") ? SAFETY3 :
  name.startsWith("safety2") ? SAFETY2 : name.startsWith("safety") ? SAFETY : name.startsWith("round4") ? ROUND4 : name.startsWith("round3") ? ROUND3 : name.startsWith("round2") ? ROUND2 : ROUND1;
export const SESSIONS = ROUND1;

function main([name, from, to]) {
  const SESSIONS = name ? listFor(name) : ROUND1;
  if (!name || !(from === "list" || (Number(from) >= 1 && Number(to) >= Number(from)))) {
    console.log("Usage: node bench/round.mjs <name> <from> <to>   or   node bench/round.mjs <name> list");
    return 2;
  }
  if (from === "list") {
    SESSIONS.forEach((s, i) => console.log(`${i + 1}. ${s.id} ${s.option} ${s.model}`));
    return 0;
  }
  // M3's rounds are finished. Since 2026-11-17 sessions get the small environment and no `npm run`, so adding to
  // them would mix two setups in one round.
  if (!name.startsWith("safety")) {
    console.log("Rounds 1-4 are finished (M3) and ran under the earlier setup; measuring again needs a new round.");
    return 2;
  }
  const dir = join(BENCH, "rounds", name);
  mkdirSync(dir, { recursive: true });
  const summary = join(dir, "summary.txt");
  let spent = 0;
  for (let n = Number(from); n <= Math.min(Number(to), SESSIONS.length); n++) {
    const s = SESSIONS[n - 1];
    const out = join(dir, `${String(n).padStart(2, "0")}-${s.id}-${s.option}-${s.model}${s.from ? `-from-${s.from}` : ""}.txt`);
    if (existsSync(out)) {
      console.log(`${n}. already run, skipped: ${out}`);
      continue;
    }
    const args = s.sample ? [join(HERE, "run.mjs"), s.sample, `edit:${s.id}`, s.model, ...(s.option === "no-plugin" ? ["--no-plugin"] : [])] : s.option === "fix" ? [join(HERE, "run.mjs"), `find-fix:${s.id}`, s.model, ...(s.from ? [`--from=${s.from}`] : [])] : [join(HERE, "run.mjs"), `find:${s.id}`, s.model, ...(s.option === "plain" ? ["--plain"] : [])];
    const r = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 30 * 60_000, maxBuffer: 64 * 1024 * 1024 });
    const text = `${r.stdout ?? ""}${r.stderr ? `\n--- stderr ---\n${r.stderr}` : ""}`;
    // A usage limit or API error (run.mjs exits 3): nothing was spent and nothing is recorded, so a later run redoes it.
    if (r.status === 3) {
      console.log(`${n}. stopped: ${/^Not run: (.*)$/m.exec(text)?.[1] ?? "Claude couldn't answer"}`);
      break;
    }
    writeFileSync(out, text);
    const cost = Number(/\$([0-9.]+);/.exec(text)?.[1] ?? 0);
    spent += cost;
    const hit = /Answer names the file: (\w+); a line within \d+: (\w+)/.exec(text);
    const turns = /(\d+) call\(s\), (\d+) turns, (\d+) s/.exec(text);
    const denied = /^Refused for lack of permission: (.*)$/m.exec(text)?.[1];
    const fixed = /Fixed: (fixed|likely fixed|not fixed|can't tell) \(([^)\n]*)/.exec(text);
    // An edit session's own summary.json (in the folder its "Run:" line names), not its printed text.
    const runDir = /^Run: (.*)$/m.exec(text)?.[1]?.trim();
    const summ = s.sample && runDir && existsSync(join(runDir, "summary.json")) ? JSON.parse(readFileSync(join(runDir, "summary.json"), "utf8")) : null;
    const editLine = (x) =>
      `Vergil spoke ${x.vergilEvents}x; wrote ${x.wrote.join(", ") || "nothing"}; after: ${x.after.map((f) => `check ${f.check} (${f.confidence}) ${f.file}:${f.line}`).join("; ") || "nothing"}; ${x.turns} turns, ${x.seconds} s${x.refused.length ? `; refused: ${x.refused.join(", ")}` : ""}`;
    const found = s.sample ? (summ ? editLine(summ) : "no summary") : s.option === "fix" ? `fix ${fixed ? `${fixed[1]} (${fixed[2].slice(0, 60)})` : /no fix prompt/.test(text) ? "none: no fix prompt" : "?"}` : `file ${hit?.[1] ?? "?"}, line ${hit?.[2] ?? "?"}`;
    const tail = s.sample ? "" : `; ${turns ? `${turns[1]} call(s), ${turns[2]} turns, ${turns[3]} s` : "?"}${denied ? `; refused: ${denied.slice(0, 120)}` : ""}`;
    const line = `${n}. ${s.id} ${s.option} ${s.model}: ${found}; $${cost.toFixed(4)}${tail}`;
    appendFileSync(summary, line + String.fromCharCode(10));
    console.log(line);
  }
  console.log(`This batch: $${spent.toFixed(2)}. All lines so far: ${summary}`);
  return 0;
}

// Runs only when started as a script, not when imported.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
