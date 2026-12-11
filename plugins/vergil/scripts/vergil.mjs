#!/usr/bin/env node
// Vergil checker. Usage: node vergil.mjs check [folder] [--json] [--only=<file>]...
//                        node vergil.mjs quiet [undo] [code]     (the /vergil:quiet skill)
//                        node vergil.mjs launch [folder] [--audit]   (/vergil:launch; --audit runs npm audit)
// --only checks just those files (the ones just edited), and is repeated for more than one.
// Exit codes: 0 = nothing found, 1 = findings, 2 = the checker couldn't do its job.
// Node built-ins only, no network (nothing leaves the computer, nothing to install). The checked project's files are data only.
import { existsSync, statSync, readFileSync, realpathSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runChecks, ruleFor } from "./lib/engine.mjs";
import { CONFIDENCE_WORDS } from "./lib/findings.mjs";
import { readState, updateState, findingIds, isCode, codeOf, knownEntry, NO_RECORDS } from "./lib/state.mjs";
import { plain, projectRoot } from "./hook.mjs";
import { quoted } from "./lib/text.mjs";
import { runAudit } from "./lib/run.mjs";
import { launchFacts, formatLaunch } from "./lib/launch.mjs";
import { formatAudit } from "./lib/audit.mjs";

const here = dirname(fileURLToPath(import.meta.url));
/** How long the full check may spend reading files (M7 bar: done within 25 s, or stopped and said so). */
const CHECK_BUDGET_MS = 15000;

function version() {
  try {
    return JSON.parse(readFileSync(join(here, "..", ".claude-plugin", "plugin.json"), "utf8")).version;
  } catch {
    return "unknown";
  }
}

/**
 * The short text report. Each finding shows its code, for /vergil:quiet; the ones in `quiet` (codes the user
 * silenced) are still listed, marked "silenced by you", so the full report never hides anything.
 */
export function formatText(result, quiet = []) {
  const ids = findingIds(result.findings);
  const out = [];
  const n = result.findings.length;
  const checks = result.checks.join(", ");
  out.push(
    n === 0
      ? `Vergil checked ${result.files} file${result.files === 1 ? "" : "s"} and found no problems (checks run: ${checks}).`
      : `Vergil checked ${result.files} file${result.files === 1 ? "" : "s"} and found ${n} problem${n === 1 ? "" : "s"} (checks run: ${checks}).`,
  );
  result.findings.forEach((f, i) => {
    const rule = ruleFor(f.check);
    out.push("");
    const mark = quiet.includes(ids[i]) ? ", silenced by you" : "";
    out.push(`${i + 1}. ${titleOf(f.check)} (${CONFIDENCE_WORDS[f.confidence]}, code ${codeOf(ids[i])}${mark})`);
    // Names from the project are cleaned as in the safety net: Claude reads this report.
    const file = quoted(f.file, 200);
    const where = f.commit ? `${file}, line ${f.line}, in old commit ${f.commit}` : `${file}, line ${f.line}`;
    out.push(`   ${where}: ${plain(f.what, 200)}${f.evidence ? `, starts with ${plain(f.evidence, 40)}` : ""}`);
    const consequence = (f.commit && rule?.consequenceInHistory) || rule?.consequence;
    if (consequence) out.push(`   ${consequence}`);
  });
  // Notes can carry the project's own text (folder names, a check's error), so they are cleaned like the rest.
  for (const note of result.notes) out.push("", `Note: ${plain(note, 600)}`);
  if (n) out.push("", "To stop warnings about one finding: /vergil:quiet <its code>.");
  return out.join("\n") + "\n";
}

const titleOf = (check) => ruleFor(check)?.title ?? `Check ${check}`;

const QUIET_USAGE = "Usage: /vergil:quiet (lists what you silenced), /vergil:quiet <code>, or /vergil:quiet undo <code>.";

/**
 * "Stop warning me" (/vergil:quiet). Only the user starts the skill (Claude can't). Claude could still run
 * this command if text planted in a project tricked it, so silencing is never hidden: silenced findings
 * still appear in /vergil:check, marked. Silencing needs the code of a finding the full check finds now.
 * Returns { code, text } (code: 0 done, 2 refused).
 */
export async function quiet(root, words, { git } = {}) {
  const [first, second, ...extra] = words;
  const undo = first === "undo";
  const code = String((undo ? second : first) ?? "").toLowerCase();
  if (extra.length || (undo && !second) || (!undo && second) || (code && !isCode(code))) return { code: 2, text: `Vergil: that isn't a finding's code (6 letters and digits, 0-9 and a-f). ${QUIET_USAGE}` };
  const { state, writable } = readState(root);
  if (!code) return { code: 0, text: listQuiet(state) };
  if (!writable) return { code: 2, text: NO_RECORDS };
  if (undo) {
    // The user types the short code; the records keep the whole id (M7 security review).
    const matching = state.quiet.filter((q) => codeOf(q) === code);
    if (!matching.length) return { code: 2, text: `Vergil: ${code} isn't silenced. /vergil:quiet lists what is.` };
    // Forgotten as well as unsilenced, so the next session start (or edit of its file) warns about it again.
    const back = (s) => {
      s.quiet = s.quiet.filter((q) => !matching.includes(q));
      for (const id of matching) delete s.known[id];
    };
    if (!updateState(root, back)) return { code: 2, text: "Vergil couldn't save its records." };
    return { code: 0, text: `Brought back ${code}: Vergil will warn about it again at the next session start or edit of its file (a problem only in an old commit shows in /vergil:check only).` };
  }
  // The same reading limit as /vergil:check, which gave the user the code (M7 code review).
  const result = await runChecks(root, { git, deadline: Date.now() + CHECK_BUDGET_MS });
  const ids = findingIds(result.findings);
  const hits = ids.map((id, i) => [id, result.findings[i]]).filter(([id]) => codeOf(id) === code);
  if (!hits.length) return { code: 2, text: `Vergil doesn't find a problem with code ${code} in this project now. /vergil:check lists each finding's code.` };
  // Two findings with one short code: never guess which one the user meant (a repo could plant a look-alike).
  if (hits.length > 1) return { code: 2, text: `Vergil: ${hits.length} findings share the code ${code}, so it won't silence either: one may be a look-alike planted in the project.` };
  const [[id, f]] = hits;
  const what = `${titleOf(f.check)} (${CONFIDENCE_WORDS[f.confidence]}), in ${plain(f.file, 100, true)} line ${f.line}`;
  if (state.quiet.includes(id)) return { code: 0, text: `Already silenced: ${what}.` };
  const silence = (s) => {
    s.quiet.push(id);
    s.known[id] = knownEntry(f); // so the list can name it
  };
  if (!updateState(root, silence)) return { code: 2, text: "Vergil couldn't save its records." };
  return {
    code: 0,
    text: `Silenced ${code}: ${what}. Vergil won't warn about it after edits or when a session starts; /vergil:check still lists it, marked "silenced by you". To undo: /vergil:quiet undo ${code}.`,
  };
}

function listQuiet(state) {
  if (!state.quiet.length) return "Nothing is silenced. To stop warnings about a finding: /vergil:quiet <its code> (the code is in the warning, and in /vergil:check).";
  const lines = state.quiet.map((id) => {
    const k = state.known[id];
    return k ? `- ${codeOf(id)}: ${titleOf(k.check)}, in ${plain(k.file, 100, true)}` : `- ${codeOf(id)}: not found in the last check`;
  });
  return [`Silenced by you (${state.quiet.length}):`, ...lines, "To bring one back: /vergil:quiet undo <code>."].join("\n");
}

export async function main(argv, { cwd = process.cwd(), env = process.env } = {}) {
  if (argv[0] === "quiet") {
    // The same project folder the safety net uses: Claude Code's project folder, else the current one.
    const root = projectRoot({ cwd: resolve(cwd) }, env);
    if (!root) {
      process.stderr.write("Vergil: run this inside a project folder (not the home folder or the top of a drive).\n");
      return 2;
    }
    const answer = await quiet(root, argv.slice(1));
    (answer.code ? process.stderr : process.stdout).write(answer.text + "\n");
    return answer.code;
  }
  if (argv[0] === "find") {
    // Removed in 0.0.8 (decision 19): in three rounds it never beat describing the problem to Claude directly.
    process.stderr.write("Vergil: /vergil:find was removed in version 0.0.8. Describe what looks wrong to Claude directly; it did better in Vergil's tests.\n");
    return 2;
  }
  if (argv[0] === "launch") return launch(argv.slice(1), { cwd, env });
  const args = argv.filter((a) => !a.startsWith("--"));
  const flags = new Set(argv.filter((a) => a.startsWith("--") && !a.startsWith("--only=")));
  const only = argv.filter((a) => a.startsWith("--only=")).map((a) => a.slice("--only=".length));
  // With no folder named, the project Claude Code has open (the one the safety net and /vergil:quiet use).
  const [command = "check", folder = env.CLAUDE_PROJECT_DIR || "."] = args;
  const usage = "Usage: node vergil.mjs check [folder] [--json] [--only=<file>]..., or node vergil.mjs quiet [undo] [code]";
  if (command !== "check") {
    process.stderr.write(`Unknown command "${command}". ${usage}\n`);
    return 2;
  }
  // A mistyped option must not quietly turn a one-file check into a full one (or the other way round).
  const unknown = [...flags].filter((f) => f !== "--json");
  if (unknown.length || args.length > 2 || only.some((p) => !p)) {
    const what = unknown.length ? `"${unknown[0]}" isn't an option` : args.length > 2 ? `"${args[2]}" is one word too many` : "--only= needs a file name";
    process.stderr.write(`Vergil: ${what}. ${usage}\n`);
    return 2;
  }
  const root = resolve(cwd, folder);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    process.stderr.write(`Vergil: "${folder}" isn't a folder.\n`);
    return 2;
  }
  const real = realpathSync(root);
  // A time limit for reading, so a huge project gets a report that says what it left out (M7).
  const result = await runChecks(real, { deadline: Date.now() + CHECK_BUDGET_MS, ...(only.length && { only }) });
  const silenced = readState(real).state.quiet; // only read: the full check never writes
  if (flags.has("--json")) {
    const { files, notes, failed, checks } = result;
    const ids = findingIds(result.findings);
    const findings = result.findings.map((f, i) => ({ ...f, code: codeOf(ids[i]), ...(silenced.includes(ids[i]) && { silenced: true }) }));
    process.stdout.write(JSON.stringify({ vergil: version(), files, checks, findings, notes, failed }, null, 2) + "\n");
  } else {
    process.stdout.write(formatText(result, silenced));
  }
  if (result.failed.length) return 2;
  return result.findings.length ? 1 : 0;
}

/**
 * The launch check (/vergil:launch). Exit 0, or 2 when it refuses or can't (the free step is loaded with the skill,
 * so findings don't change the exit code).
 * - `launch [folder]`: the free part. The full check, then what a live app must do first, what Vergil can't see,
 *   whether npm audit can run, and the files the review should read. Runs nothing of the app; nothing leaves.
 * - `launch [folder] --audit`: npm audit, after the user's yes. The skill never pre-allows it, so Claude Code asks too.
 */
async function launch(words, { cwd, env }) {
  const usage = "Usage: node vergil.mjs launch [folder] [--audit]";
  const flags = words.filter((w) => w.startsWith("--"));
  const folders = words.filter((w) => !w.startsWith("--"));
  if (flags.some((f) => f !== "--audit") || flags.length > 1 || folders.length > 1) {
    const what = flags.find((f) => f !== "--audit") ?? (flags.length > 1 ? flags[1] : folders[1]);
    process.stderr.write(`Vergil: "${plain(what, 40)}" isn't understood here. ${usage}\n`);
    return 2;
  }
  const root = resolve(cwd, folders[0] ?? (env.CLAUDE_PROJECT_DIR || "."));
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    process.stderr.write(`Vergil: "${plain(folders[0] ?? root, 200, true)}" isn't a folder.\n`);
    return 2;
  }
  const real = realpathSync(root);
  if (flags.length) {
    process.stdout.write(formatAudit(await runAudit(real)));
    return 0;
  }
  const result = await runChecks(real, { keepProject: true, deadline: Date.now() + CHECK_BUDGET_MS });
  const silenced = readState(real).state.quiet; // only read
  const head = "Vergil's launch check, free part: nothing of the app was run, and nothing left this computer.\n\n";
  process.stdout.write(head + formatText(result, silenced) + formatLaunch(await launchFacts(real, result)));
  return 0;
}

/** True when this file is the script being run. Compares real paths, so a shortcut to it still works. */
function isMain() {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (err) => {
      process.stderr.write(`Vergil couldn't finish: ${plain(err?.message ?? err, 300)}\n`);
      process.exitCode = 2;
    },
  );
}
