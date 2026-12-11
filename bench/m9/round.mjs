// M9, task H: the head-to-head round, run only after the author's approval for it. Resumable: a session with a saved record
// is skipped. Stops at once when a usage limit cuts a session off, after 3 failed sessions in a row, and before
// going past `stop` dollars (130% of the approved estimate). Ordered run, then case, then setup, so a round stopped
// part-way still has every setup on the same cases.
//   node bench/m9/round.mjs freeze                    a copy of the plugin at the last commit, for M9_PLUGIN
//   node bench/m9/round.mjs list
//   node bench/m9/round.mjs run --stop=<dollars>     needs M9_PLUGIN set to the frozen copy
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "../m7/setup.mjs";
import { M9 } from "./paths.mjs";
import { cases, runSession, RUNS, SETUPS } from "./session.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const FROZEN = join(M9, "frozen");
const REPS = 2;

export function plan() {
  const out = [];
  for (let rep = 1; rep <= REPS; rep++) for (const c of cases()) for (const setup of SETUPS) out.push({ id: c.id, setup, rep });
  return out;
}

/** The plugin as committed (git archive of HEAD), so edits during the round can't change what's tested. */
function freeze() {
  const head = git(REPO, ["rev-parse", "--short=12", "HEAD"]).trim();
  if (git(REPO, ["status", "--porcelain", "--", "plugins/vergil"]).trim()) throw new Error("plugins/vergil has changes that aren't committed; commit first");
  const dir = join(FROZEN, head);
  if (!existsSync(join(dir, "plugins", "vergil"))) {
    mkdirSync(dir, { recursive: true });
    const tar = join(FROZEN, `${head}.tar`);
    git(REPO, ["archive", "--format=tar", "-o", tar, "HEAD", "plugins/vergil"]);
    // Windows 10 and later ship tar.exe, Git Bash its own tar; relative paths, since GNU tar reads "C:" as a host.
    const r = spawnSync("tar", ["-xf", `${head}.tar`, "-C", head], { cwd: FROZEN, encoding: "utf8", windowsHide: true });
    if (r.status !== 0) throw new Error(`tar failed: ${String(r.stderr).slice(0, 200)}`);
  }
  return join(dir, "plugins", "vergil");
}

function main([cmd, ...flags]) {
  if (cmd === "freeze") {
    console.log(freeze());
    return 0;
  }
  const list = plan();
  if (cmd === "list") {
    list.forEach((s, i) => console.log(`${i + 1}. ${s.id} ${s.setup} r${s.rep}`));
    console.log(`${list.length} sessions`);
    return 0;
  }
  if (cmd !== "run") {
    console.log("Usage: node bench/m9/round.mjs freeze | list | run --stop=<dollars>");
    return 2;
  }
  const stop = Number((flags.find((f) => f.startsWith("--stop=")) ?? "").slice(7));
  if (!(stop > 0)) {
    console.log("Give --stop=<dollars>: the most this round may spend before it stops to ask (130% of the approved estimate).");
    return 2;
  }
  const plugin = process.env.M9_PLUGIN ? resolve(process.env.M9_PLUGIN) : "";
  if (!plugin.toLowerCase().startsWith(resolve(FROZEN).toLowerCase()) || !existsSync(join(plugin, ".claude-plugin"))) {
    console.log("Set M9_PLUGIN to the frozen copy first (node bench/m9/round.mjs freeze prints it).");
    return 2;
  }
  const log = join(RUNS, "_round.log");
  mkdirSync(RUNS, { recursive: true });
  let spent = 0;
  let failedInRow = 0;
  for (const [i, s] of list.entries()) {
    const folder = join(RUNS, s.id, `${s.setup}-r${s.rep}`);
    const done = join(folder, "record.json");
    if (existsSync(done)) {
      spent += JSON.parse(readFileSync(done, "utf8")).cost ?? 0;
      continue;
    }
    if (spent >= stop) {
      console.log(`Stopped before session ${i + 1}: $${spent.toFixed(2)} spent, the stop is $${stop}. Ask the author.`);
      return 3;
    }
    let r;
    try {
      r = runSession(s.id, s.setup, s.rep);
    } catch (e) {
      r = { cost: 0, seconds: 0, error: true, message: String(e.message).slice(0, 200) };
    }
    spent += r.cost ?? 0;
    const line = `${new Date().toISOString()} ${i + 1}/${list.length} ${s.id} ${s.setup} r${s.rep}: $${(r.cost ?? 0).toFixed(3)} ${r.seconds}s${r.capHit ? " CAP" : ""}${r.limitHit ? " LIMIT" : ""}${r.error ? " ERROR " + (r.message ?? "") : ""}${r.sg?.reviews?.length ? " SG-REVIEW" : ""} (round $${spent.toFixed(2)})`;
    appendFileSync(log, line + "\n");
    console.log(line);
    if (r.limitHit) {
      // The cut-off session is moved aside (not deleted), so the round resumes with it after the limit resets.
      if (existsSync(done)) renameSync(folder, `${folder}-limit-${Date.now()}`);
      console.log("A usage limit cut this session off. Stopped; run the same command again after the reset.");
      return 4;
    }
    failedInRow = r.error ? failedInRow + 1 : 0;
    if (failedInRow >= 3) {
      console.log("3 sessions in a row failed. Stopped, to look at why before spending more.");
      return 5;
    }
  }
  console.log(`Round done: ${list.length} sessions, $${spent.toFixed(2)}.`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === resolve(process.argv[1]).toLowerCase()) process.exitCode = main(process.argv.slice(2));
