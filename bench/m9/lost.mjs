// M9, E4 ("nothing real lost"): which M7 and M8 cases Vergil's checks catch, free, from the saved snapshots.
//   node bench/m9/lost.mjs [plugin folder]     prints { m7: { case: ["check N confidence", …] }, m8: … } as JSON
// A case is caught when a finding sits in one of its answer key's files, within its key lines (2 lines either side).
// Run it with the plugin before and after a fix (a git worktree of the earlier commit) and compare the two.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const plugin = resolve(process.argv[2] ?? join(import.meta.dirname, "..", "..", "plugins", "vergil"));
const { runChecks } = await import(pathToFileURL(join(plugin, "scripts", "lib", "engine.mjs")).href);
const out = {};
for (const bench of ["m7", "m8"]) {
  const base = join(homedir(), "vergil-bench", bench);
  out[bench] = {};
  if (!existsSync(join(base, "snap"))) {
    out[bench] = "no snapshots on this computer (bench/m7/setup.mjs snap makes them)";
    continue;
  }
  for (const id of readdirSync(join(base, "snap")).sort()) {
    const keyFile = join(base, "keys", `${id}.json`);
    if (!existsSync(keyFile)) continue;
    const key = JSON.parse(readFileSync(keyFile, "utf8")).answer.filter((k) => k.file && Array.isArray(k.lines) && k.lines.length);
    if (!key.length) continue; // a clean control
    const { findings } = await runChecks(join(base, "snap", id), { deadline: Date.now() + 120_000 });
    const hit = findings.filter((f) => key.some((k) => k.file === f.file && f.line >= Math.min(...k.lines) - 2 && f.line <= Math.max(...k.lines) + 2));
    out[bench][id] = [...new Set(hit.map((f) => `check ${f.check} ${f.confidence}`))];
  }
}
console.log(JSON.stringify(out, null, 1));
