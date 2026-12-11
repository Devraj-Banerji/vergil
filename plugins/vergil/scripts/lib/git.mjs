// The one place the checker starts another program: git, to read the project's own git records (decision 7).
// A project's git settings are untrusted, like its code: some of them tell git to start a program. So git is
// - started with fixed arguments and no shell (execFileSync), with a time limit;
// - started from Vergil's own folder, pointed at the project with -C. On Windows a program is looked for in
//   the current folder first, so a "git.exe" inside the project could otherwise be started instead;
// - given safe settings on its command line, which override the project's own settings;
// - kept off the network, so a "partial clone" can't fetch missing files from a server;
// - used for read-only commands only: never `status` or `diff` of the working files, which can start
//   file-watching and file-filter programs.
// Node built-ins only. The project's paths go to git as data (after "--" or on stdin), never as options.
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SKIP_DIRS, BUILD_DIRS, LOCK_FILES, MAX_LINE } from "./files.mjs";

const SAFE_DIR = dirname(fileURLToPath(import.meta.url));
export const TIMEOUT_MS = 20_000;
const MAX_OUTPUT = 256 * 1024 * 1024;

/** Settings that override the project's own, given as `-c name=value`. */
export const SAFE_SETTINGS = [
  "core.fsmonitor=false", // a file-watching program
  "core.hooksPath=/dev/null", // hook programs (read-only commands start none; this is a second lock). Git for Windows reads /dev/null too.
  "log.showSignature=false", // would start gpg to check signed commits
  "protocol.allow=never", // no network at all...
  // ...and for each protocol by name too: a project's own per-protocol setting would beat the general one
  // (security review, M1 task 2). "ext" and "file" can start programs or read other folders without a network.
  ...["ext", "file", "ssh", "git", "http", "https"].map((p) => `protocol.${p}.allow=never`),
  // Fixed output, so the project's display settings can't confuse the reading below.
  "core.quotePath=false",
  "log.showRoot=true", // the first commit too, which a project setting could otherwise hide
  "color.ui=false",
  "diff.noprefix=false",
  "diff.mnemonicPrefix=false",
  "diff.relative=false",
  "diff.suppressBlankEmpty=false",
];

/** Options for `git log -p` that keep text-conversion and outside diff programs from starting. */
export const SAFE_LOG_OPTIONS = ["--no-textconv", "--no-ext-diff", "--no-color", "--src-prefix=a/", "--dst-prefix=b/"];

/** The environment for git: none of the caller's GIT_ settings, no system settings, no prompts. */
function safeEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^GIT_/i.test(k)) env[k] = v;
  return {
    ...env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_NO_LAZY_FETCH: "1",
    GIT_OPTIONAL_LOCKS: "0",
    LC_ALL: "C",
    ...extra,
  };
}

/**
 * Runs one git command on the project. Never throws: returns { status, stdout, stderr, code }.
 * With `buffer`, stdout is the exact bytes (a Buffer), for file contents.
 */
function run(root, args, { env, input, buffer = false } = {}) {
  const argv = ["--no-pager", ...SAFE_SETTINGS.flatMap((s) => ["-c", s]), "-C", root, ...args];
  try {
    const stdout = execFileSync("git", argv, {
      cwd: SAFE_DIR,
      env,
      input,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      ...(buffer ? {} : { encoding: "utf8" }), // no encoding: the exact bytes
      timeout: TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT,
      windowsHide: true,
      shell: false,
    });
    return { status: 0, stdout, stderr: "" };
  } catch (err) {
    return {
      status: typeof err.status === "number" ? err.status : null,
      stdout: String(err.stdout ?? ""),
      stderr: String(err.stderr ?? ""),
      code: err.code,
    };
  }
}

const firstLine = (s) => String(s).trim().split(/\r?\n/)[0].replace(/^(fatal|error): /, "");

/** Pathspecs that leave out installed packages, build output and lock files, as the file reader does. */
const EXCLUDES = [
  ...[...SKIP_DIRS, ...BUILD_DIRS].map((d) => `:(exclude,glob)**/${d}/**`),
  ...[...LOCK_FILES].map((f) => `:(exclude,glob)**/${f}`),
];

/**
 * Git's records for the project at `root`. Everything is read only when first asked for, then kept.
 * Methods return null when git can't answer, and say why in `notes` (shown in the report).
 * `env` adds to git's environment; the tests use it to switch off the computer's own git settings.
 */
export function openGit(root, { env: extraEnv } = {}) {
  const env = safeEnv(extraEnv);
  const notes = [];
  const cache = {};
  let state;

  function ready() {
    if (state === undefined) {
      const r = run(root, ["rev-parse", "--is-inside-work-tree"], { env });
      if (r.code === "ENOENT") {
        state = "no-git";
        notes.push("Git isn't installed on this computer, so old commits weren't checked.");
      } else if (r.status === 0 && r.stdout.trim() === "true") {
        state = ownsGitFolder() ? "ok" : "elsewhere";
        if (state === "elsewhere") notes.push("This project's git records point to a folder that isn't its own, so Vergil didn't read them (no old commits, no compare).");
      } else if (/not a git repository/i.test(r.stderr) || r.stdout.trim() === "false") {
        state = "not-a-repo";
        notes.push("This project isn't saved in git, so old commits weren't checked.");
      } else {
        state = "error";
        notes.push(`Git couldn't read this project (${firstLine(r.stderr) || r.code || "no reason given"}), so old commits weren't checked.`);
      }
    }
    return state === "ok";
  }

  /**
   * True when the git folder git found really is this project's own (security review, M3 task 2). A project
   * handed over as a zip can hold a ".git" file ("gitdir: ../other/.git") or a "commondir" file that points
   * git at another repo on the computer, and Vergil would then show that repo's files. Accepted:
   * - a real .git folder at the top of the project (or of a repo above it), with its own records;
   * - a linked worktree (<main>/.git/worktrees/<name>) whose "gitdir" file points back at this .git;
   * - a submodule's folder whose core.worktree points back at this project.
   * The other repo's own files hold these back-pointers, so a planted file can't fake them.
   */
  function ownsGitFolder() {
    const r = run(root, ["rev-parse", "--absolute-git-dir", "--git-common-dir", "--show-toplevel"], { env });
    if (r.status !== 0) return false;
    const [gitDir = "", commonDir = "", top = ""] = r.stdout.split(/\r?\n/);
    const real = (p) => {
      try {
        return p ? realpathSync(isAbsolute(p) ? p : resolve(root, p)) : null;
      } catch {
        return null;
      }
    };
    const same = (a, b) => Boolean(a && b) && (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
    const gd = real(gitDir);
    const common = real(commonDir);
    const tp = real(top);
    if (!gd || !common || !tp) return false;
    const dotGit = real(join(tp, ".git"));
    if (same(gd, dotGit) && same(common, gd)) return true;
    if (same(dirname(gd), real(join(common, "worktrees")))) {
      let back = "";
      try {
        back = readFileSync(join(gd, "gitdir"), "utf8").trim();
      } catch {
        // not a worktree
      }
      if (same(real(back), dotGit)) return true;
    }
    if (same(common, gd)) {
      const w = run(root, ["config", "--get", "core.worktree"], { env });
      const worktree = w.status === 0 ? w.stdout.trim() : "";
      // git works out the top folder from core.worktree itself, so the two always agree; what proves the folder is
      // really a submodule is its own .git file pointing at this git folder (whole-repo review, 2026-11-17: a planted
      // .git folder whose core.worktree names a folder above passed without it).
      let pointer = "";
      try {
        pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(tp, ".git"), "utf8"))?.[1]?.trim() ?? "";
      } catch {
        // no .git file there: not a submodule
      }
      const backToUs = pointer && same(real(isAbsolute(pointer) ? pointer : resolve(tp, pointer)), gd);
      if (worktree && backToUs && same(real(isAbsolute(worktree) ? worktree : resolve(gd, worktree)), tp)) return true;
    }
    return false;
  }

  /** True for a "partial clone": its settings name a server that keeps some of its files. */
  function isPartialClone() {
    const r = run(root, ["config", "--get-regexp", "^(extensions\\.partialclone|remote\\..*\\.promisor)$"], { env });
    if (r.status !== 0) return r.status !== 1; // 1 = no such setting; anything else: be careful, say yes
    return r.stdout.split("\n").some((line) => {
      const [name, value = ""] = line.trim().split(/\s+/, 2);
      return name === "extensions.partialclone" ? value !== "" : name && !/^(false|no|off|0)$/i.test(value);
    });
  }

  function failed(what, r) {
    notes.push(`Git couldn't list ${what} (${firstLine(r.stderr) || r.code || "no reason given"}).`);
    return null;
  }

  return {
    notes,
    available: ready,
    /** Why git is or isn't used: "ok", "no-git", "not-a-repo", "elsewhere" (not the project's own) or "error". */
    state: () => (ready(), state),

    /** The files saved in git now, as paths relative to the project. */
    tracked() {
      if (!ready()) return null;
      if (!("tracked" in cache)) {
        const r = run(root, ["ls-files", "-z"], { env });
        cache.tracked = r.status === 0 ? new Set(r.stdout.split("\0").filter(Boolean)) : failed("the files it holds", r);
      }
      return cache.tracked;
    },

    /** Which of `paths` git would leave out (by .gitignore and the user's own exclude settings). */
    ignored(paths) {
      if (!ready()) return null;
      if (!paths.length) return new Set();
      const r = run(root, ["check-ignore", "--stdin", "-z"], { env, input: paths.join("\0") + "\0" });
      if (r.status === 0 || r.status === 1) return new Set(r.stdout.split("\0").filter(Boolean));
      return failed("which files it ignores", r);
    },

    /**
     * Every line ever added to the project, from every commit on every branch, merges and stashes too
     * (--cc shows the lines typed while resolving a merge): { changes, partial }.
     * Each change is { commit, path, lines: [{ n, text, added }] }, newest commit first; `n` is the line
     * number in that commit. Lines around the added ones come too (added: false), for context.
     */
    history() {
      if (!ready()) return null;
      if (!("history" in cache) && isPartialClone()) {
        // Some old files are kept only on a server: reading them would make git download them, and older git
        // can't be told not to. So old commits aren't read at all.
        notes.push("This project is a partial copy of a git project (some old files are kept only on a server), so old commits weren't checked.");
        cache.history = null;
      }
      if (!("history" in cache)) {
        const args = ["log", "--all", "--full-history", "--no-renames", "-p", "--cc", "-U3", "--relative", ...SAFE_LOG_OPTIONS, "--format=%x01%H", "--", ".", ...EXCLUDES];
        const r = run(root, args, { env });
        if (r.status === 0) {
          cache.history = { changes: parseLog(r.stdout), partial: false };
        } else if ((r.code === "ETIMEDOUT" || r.code === "ENOBUFS") && r.stdout) {
          notes.push("Your project's history is too big to read in one go, so only the newest commits were checked for keys.");
          cache.history = { changes: parseLog(r.stdout), partial: true };
        } else if (/does not have any commits/i.test(r.stderr)) {
          cache.history = { changes: [], partial: false };
        } else {
          cache.history = failed("old commits", r);
        }
      }
      return cache.history;
    },
  };
}

/** Undoes git's quoting of an unusual file name: "b/caf\303\251.ts" becomes b/café.ts. */
export function unquotePath(s) {
  if (!s.startsWith('"') || !s.endsWith('"') || s.length < 2) return s;
  const bytes = [];
  const named = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11 };
  for (let i = 1; i < s.length - 1; i++) {
    if (s[i] !== "\\") {
      bytes.push(...Buffer.from(s[i]));
      continue;
    }
    const d = s[++i];
    if (/[0-7]/.test(d)) {
      bytes.push(parseInt(s.slice(i, i + 3), 8) & 0xff);
      i += 2;
    } else {
      bytes.push(named[d] ?? d.charCodeAt(0));
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

/** A hunk header: "@@ -1,3 +1,4 @@", or "@@@ -1,3 -1,3 +1,4 @@@" for a merge (one column per parent). */
const HUNK = /^(@{2,}) (?:-\d+(?:,\d+)? )+\+(\d+)(?:,\d+)? @{2,}/;

/**
 * Reads `git log -p --cc --format=%x01%H` output. Commit lines start with \x01, which no diff line can.
 * Inside a hunk each line starts with one mark per parent ("+", "-" or " "), or is "\ No newline…";
 * anything else ends the hunk. In a merge, a line with a "+" is new in the merge (typed while resolving a
 * conflict, or brought in from the other branch) and a line with a "-" isn't in the result.
 */
export function parseLog(text) {
  const changes = [];
  let commit = "";
  let change = null;
  let cols = 0; // marks per line in the current hunk; 0 = not in a hunk
  let n = 0;
  const cut = (s) => (s.length > MAX_LINE ? s.slice(0, MAX_LINE) : s);
  for (const raw of text.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (cols) {
      const marks = line.slice(0, cols);
      if (line.length >= cols && /^[+\- ]+$/.test(marks)) {
        if (!marks.includes("-") && change) change.lines.push({ n: n++, text: cut(line.slice(cols)), added: marks.includes("+") });
        continue;
      }
      if (line.startsWith("\\")) continue;
      cols = 0; // fall through: this line is a header
    }
    if (line.startsWith("\x01")) {
      commit = line.slice(1, 8);
      change = null;
    } else if (line.startsWith("diff --git ") || line.startsWith("diff --cc ") || line.startsWith("diff --combined ")) {
      change = null;
    } else if (line.startsWith("+++ ")) {
      // Git adds a tab after a name with a space in it.
      const p = unquotePath(line.slice(4).replace(/\t$/, ""));
      change = p.startsWith("b/") ? { commit, path: p.slice(2), lines: [] } : null; // "/dev/null": deleted
      if (change) changes.push(change);
    } else {
      const m = HUNK.exec(line);
      if (m) {
        cols = m[1].length - 1;
        n = Number(m[2]);
      }
    }
  }
  return changes.filter((c) => c.lines.length);
}
