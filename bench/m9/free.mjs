// M9's free measurement (docs/PROTOCOL.md, E1): Vergil's full check on the cloned apps, $0, nothing leaves.
//   node bench/m9/free.mjs run <tuning|heldout>      the check on each app of that split; saved privately
//   node bench/m9/free.mjs list <tuning|heldout>     every "sure" finding, and the "likely" count per app
//   node bench/m9/free.mjs sample <tuning|heldout> [n]   n "likely" findings drawn by a fixed seed (default 20)
// The results name real apps and real files, so they stay in ~/vergil-bench/m9/private/free/ (decision 23).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { M9 } from "./paths.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "..", "plugins", "vergil", "scripts", "vergil.mjs");
const OUT = join(M9, "private", "free");
const NL = String.fromCharCode(10);

function apps(split) {
  if (split !== "tuning" && split !== "heldout") throw new Error("say tuning or heldout");
  return JSON.parse(readFileSync(join(M9, "private", "apps.json"), "utf8")).apps.filter((a) => a.split === split);
}

/** The full check, as `/vergil:check` runs it (the session-start check reads the same rules on the same files). */
function check(dir) {
  try {
    return JSON.parse(execFileSync(process.execPath, [CLI, "check", dir, "--json"], { encoding: "utf8", maxBuffer: 64 << 20, timeout: 300_000, env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT } }));
  } catch (err) {
    // Exit 1 means "findings"; the JSON is still on standard output.
    if (err.stdout) return JSON.parse(err.stdout);
    throw err;
  }
}

function run(split) {
  mkdirSync(OUT, { recursive: true });
  for (const a of apps(split)) {
    // Only the pinned commit is measured (M9 code review: a clone moved by hand would be checked under the wrong label).
    const head = execFileSync("git", ["-C", a.dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    if (head !== a.commit) throw new Error(`${a.id} is at ${head}, not its pinned commit ${a.commit}`);
    const r = check(a.dir);
    writeFileSync(join(OUT, `${a.id}.json`), JSON.stringify({ id: a.id, commit: a.commit, ...r }, null, 1) + NL);
    const n = (level) => r.findings.filter((f) => f.confidence === level).length;
    console.log(`${a.id}: ${r.files} files, ${n("sure")} sure, ${n("likely")} likely, ${n("confirm")} please confirm${r.failed.length ? `, ${r.failed.length} failed` : ""}${r.notes.length ? `, notes: ${r.notes.join(" | ").slice(0, 200)}` : ""}`);
  }
}

function load(split) {
  return apps(split).map((a) => ({ app: a, r: JSON.parse(readFileSync(join(OUT, `${a.id}.json`), "utf8")) }));
}

function list(split) {
  for (const { app, r } of load(split)) {
    const sure = r.findings.filter((f) => f.confidence === "sure");
    console.log(`${app.id} (${r.findings.filter((f) => f.confidence === "likely").length} likely)`);
    for (const f of sure) console.log(`  [${f.check}] ${f.file}:${f.line}  ${f.what}`);
  }
}

function sample(split, n = 20) {
  const all = load(split).flatMap(({ app, r }) => r.findings.filter((f) => f.confidence === "likely").map((f) => ({ id: app.id, ...f })));
  const key = (f) => createHash("sha256").update(`m9-likely|${f.id}|${f.check}|${f.file}|${f.line}`).digest("hex");
  const picked = all.map((f) => ({ f, k: key(f) })).sort((a, b) => (a.k < b.k ? -1 : 1)).slice(0, n);
  console.log(`${all.length} likely findings; ${picked.length} drawn`);
  for (const { f } of picked) console.log(`  ${f.id} [${f.check}] ${f.file}:${f.line}  ${f.what}`);
}

const [cmd, split, n] = process.argv.slice(2);
if (!existsSync(join(M9, "private", "apps.json"))) throw new Error("no apps yet: run node bench/m9/apps.mjs clone first");
if (cmd === "run") run(split);
else if (cmd === "list") list(split);
else if (cmd === "sample") sample(split, n ? Number(n) : 20);
else console.log("Usage: node bench/m9/free.mjs run|list|sample <tuning|heldout> [n]");
