// Runs every check on a project and collects the findings. Rules decide; nothing here judges.
import { readProject } from "./files.mjs";
import { sortFindings } from "./findings.mjs";
import { openGit } from "./git.mjs";
import { RULES } from "../rules/index.mjs";

/**
 * Checks the project at `root`. Returns { files, findings, notes, failed, checks, only? }:
 * `failed` lists checks that crashed, so a crash is reported instead of looking like "nothing found".
 * `git` replaces the project's git records (tests); `gitOptions` is passed to openGit.
 *
 * `only` is "just these files" mode, for the files just edited (the safety net): only what they need is read
 * (see readProject), old commits aren't read (an edit can't change them), a check that has `appliesTo` runs
 * only if one of the files is its kind (so a code edit starts no git program), and only findings in these
 * files are reported. A problem an edit causes in another file is left to the full check. One known
 * difference: check 3 names a secret setting once, where the full check first meets it; with only some
 * files read, that can be the edited file instead, which still holds the problem.
 *
 * `keepProject: true` also returns the files read (`project`), for the launch check.
 *
 * `deadline` (a time, Date.now() style): no file is read after it, and a note says how many weren't (M7).
 *
 * `history: false` leaves old commits out (the safety net's session start: reading a long history can take
 * many seconds, and /vergil:check still reads it).
 */
export async function runChecks(root, { rules = RULES, git, gitOptions, only, history = true, keepProject = false, deadline, maxFiles } = {}) {
  const project = await readProject(root, { only, deadline, maxFiles });
  const projectGit = git ?? openGit(root, gitOptions);
  const now = only || !history; // the files as they are now, no old commits
  project.git = now ? { ...projectGit, history: () => null } : projectGit;
  const edited = only ? new Set(project.only) : null;
  const run = only ? rules.filter((r) => !r.appliesTo || project.only.some(r.appliesTo)) : rules;
  const findings = [];
  const notes = [...project.notes];
  const failed = [];
  for (const rule of run) {
    try {
      findings.push(...rule.run(project).filter((f) => !edited || (edited.has(f.file) && !f.commit)));
    } catch (err) {
      failed.push(rule.check);
      notes.push(`Check ${rule.check} couldn't run (${err?.message ?? err}).`);
    }
  }
  // When old commits aren't read, git's notes about them don't apply.
  for (const note of projectGit.notes ?? []) if (!notes.includes(note) && !(now && /old commits/.test(note))) notes.push(note);
  const read = new Set(project.files.map((f) => f.path));
  const checked = only ? project.only.filter((p) => read.has(p)) : null; // the edited files really read
  return {
    files: checked ? checked.length : project.files.length, // what was really read
    findings: sortFindings(findings),
    notes,
    failed,
    checks: run.map((r) => r.check),
    // Whether the whole project was read; if not, `readPaths` lists what was, so only that replaces old records.
    complete: project.complete !== false,
    ...(project.complete === false && { readPaths: [...read] }),
    ...(checked && { only: checked, unread: project.unread ?? [] }),
    // The files read, for the launch check's free step, so it doesn't read them all again. Never for JSON output.
    ...(keepProject && { project }),
  };
}

/** The rule for a check number, for its title and consequence. */
export function ruleFor(check, rules = RULES) {
  return rules.find((r) => r.check === check);
}
