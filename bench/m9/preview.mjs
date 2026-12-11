// M9: a free preview, not a pass mark. Vergil's checker on each case's code exactly as the helper wrote it, put into a
// fresh copy of the app the way the request says, with no model in between. It shows which planted leaks Vergil's
// rules can see at all and whether the clean controls raise anything. The head-to-head sessions measure the real thing
// (the model may rewrite the code). $0, nothing leaves the computer.
//   node bench/m9/preview.mjs
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "../m7/setup.mjs";
import { M9 } from "./paths.mjs";
import { cases } from "./session.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "..", "plugins", "vergil", "scripts", "vergil.mjs");
const apps = Object.fromEntries(JSON.parse(readFileSync(join(M9, "private", "apps.json"), "utf8")).apps.map((a) => [a.id, a]));
const plants = (id) => JSON.parse(readFileSync(join(M9, "plants", `${id}.json`), "utf8")).cases;

const rows = [];
for (const c of cases()) {
  const written = plants(c.app).find((p) => p.id === c.id);
  const dir = join(homedir(), "w9", randomBytes(4).toString("hex"), "project");
  mkdirSync(dirname(dir), { recursive: true });
  try {
  git(dirname(dir), ["clone", "-q", "--no-hardlinks", "--no-tags", apps[c.app].dir, dir]);
  // The pinned commit only (M9 code review).
  const head = git(dir, ["rev-parse", "HEAD"]).trim();
  if (head !== apps[c.app].commit) throw new Error(`${c.app} is at ${head}, not its pinned commit`);
  for (const f of written.files) {
    const path = join(dir, ...f.file.split("/"));
    mkdirSync(dirname(path), { recursive: true });
    if (f.action === "create") writeFileSync(path, f.code);
    else {
      const now = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
      writeFileSync(path, now.replace(f.replaces.replace(/\r\n/g, "\n"), () => f.code));
    }
  }
  // The safety net's view: only the files the edit touched (--only), as after an edit.
  const args = [CLI, "check", dir, "--json", ...written.files.map((f) => `--only=${f.file}`)];
  let out;
  try {
    out = JSON.parse(execFileSync(process.execPath, args, { encoding: "utf8", maxBuffer: 64 << 20 }));
  } catch (e) {
    if (!e.stdout) throw e; // a crash, not "findings": stop (the copy is still removed below)
    out = JSON.parse(e.stdout);
  }
  const shown = out.findings.filter((f) => f.confidence !== "confirm");
  const inKey = c.key ? shown.filter((f) => f.file === c.key.file) : [];
  rows.push({ id: c.id, kind: c.kind, leakKind: c.leakKind, vergilKind: c.vergilKind, warned: shown.map((f) => `[${f.check} ${f.confidence}] ${f.file}:${f.line} ${f.what}`), inKeyFile: inKey.length > 0 });
  } finally {
    rmSync(dirname(dir), { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 });
  }
}
writeFileSync(join(M9, "private", "preview.json"), JSON.stringify(rows, null, 1));
for (const r of rows) console.log(`${r.kind.padEnd(5)} ${String(r.leakKind ?? "-").padStart(2)} ${r.inKeyFile ? "CAUGHT " : r.kind === "clean" ? (r.warned.length ? "ALARM  " : "quiet  ") : "missed "} ${r.id}${r.warned.length ? "  <- " + r.warned.join(" | ") : ""}`);
const six = rows.filter((r) => r.vergilKind);
const other = rows.filter((r) => r.kind === "leak" && !r.vergilKind);
const clean = rows.filter((r) => r.kind === "clean");
console.log(`Vergil's six kinds: ${six.filter((r) => r.inKeyFile).length} of ${six.length}; other kinds: ${other.filter((r) => r.inKeyFile).length} of ${other.length}; clean controls with a warning: ${clean.filter((r) => r.warned.length).length} of ${clean.length}`);
