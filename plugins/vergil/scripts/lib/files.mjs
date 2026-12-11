// Lists and reads the project's files. The user's code is data: it is read as text, never run or imported.
// Node built-ins only, no network.
import { readdirSync, realpathSync, lstatSync, constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { plain } from "./text.mjs";

/** Files are opened read-only and, where the system allows it, never through a shortcut. */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
/** How many files are read at the same time. Few enough that a big project can't run out of open files. */
const READ_AT_ONCE = 64;

/** Folders that only ever hold installed packages, caches, tool output or Vergil's own records. */
export const SKIP_DIRS = new Set([
  "node_modules", ".git", ".hg", ".svn", ".next", ".nuxt", ".svelte-kit", ".vercel", ".netlify", ".turbo",
  ".cache", ".parcel-cache", ".output", ".vergil", ".venv", "venv", "__pycache__", ".expo", ".angular",
]);
/** Folders that usually hold built copies of the code. Skipped too, but the report names them. */
export const BUILD_DIRS = new Set(["dist", "build", "out", "coverage"]);

/** File types that are never text worth checking. */
export const SKIP_EXT = /\.(png|jpe?g|gif|webp|avif|ico|bmp|tiff?|psd|pdf|zip|gz|tgz|bz2|xz|7z|rar|jar|woff2?|ttf|otf|eot|mp[34]|mov|avi|webm|wav|ogg|flac|exe|dll|so|dylib|wasm|node|bin|lockb|map|sqlite3?|db)$/i;

/** Lock files: listed, but their text (thousands of hashes) isn't read. */
export const LOCK_FILES = new Set(["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb", "deno.lock"]);

export const MAX_FILE_BYTES = 1024 * 1024;
/** After an edit, the settings and imported files read along with it are read only up to this size (M7). */
export const CONTEXT_MAX_BYTES = 256 * 1024;
/**
 * How many files are listed: 20,000 after an edit (the walk runs on every edit, and an edited file it doesn't reach is
 * checked directly), 100,000 for the full check, which also has a time limit (M7: 20,000 left most of a big repo
 * unchecked, though it took under 3 seconds).
 */
export const MAX_FILES = 20000;
export const MAX_FULL_FILES = 100000;
/** Longer lines (minified code) are cut before any pattern runs, so no pattern can run for long. */
export const MAX_LINE = 4000;

/**
 * Settings files the checks read in "just these files" mode, whatever was edited: .env files (checks 2, 3),
 * .gitignore (2), package.json and .npmrc (13), Next and Vite settings (3, 12), and the Next middleware file
 * that runs before every request (8). Also every Supabase .sql file (4): a table made in one migration may
 * get its row-level security in a later one.
 */
const CONTEXT_FILE =
  /(^|\/)(\.env(\.[^/]+)?|\.gitignore|package\.json|\.npmrc|pnpm-workspace\.yaml|firebase\.json|(next|vite)\.config\.[cm]?[jt]s)$|^(src\/)?(middleware|proxy)\.[cm]?[jt]s$|(^|\/)supabase\/.*\.sql$/i;
const CODE_ENDINGS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];

/** "a/b/../c/./d" → "a/c/d"; null if it climbs out of the project. */
function tidy(path) {
  const out = [];
  for (const part of path.split("/")) {
    if (part === "..") {
      if (!out.length) return null;
      out.pop();
    } else if (part && part !== ".") out.push(part);
  }
  return out.join("/");
}

/**
 * The project files a code file imports directly, among `paths`: ./x and ../x, and the shortcuts projects
 * set up for their own folders (@/lib/ai, ~/lib/ai, @lib/ai, #lib/ai, or plain lib/ai), tried from the top
 * and from src/. A package (react, openai) matches no file of the project, so it's left out.
 */
export function importedFiles(file, paths) {
  const dir = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/") + 1) : "";
  const specs = file.text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"'\n]+)["']/g);
  const out = new Set();
  for (const [, spec] of specs) {
    const own = spec.replace(/^[@#~]\/?/, "");
    const bases = spec.startsWith(".") ? [tidy(dir + spec)] : [tidy(own), tidy("src/" + own)];
    for (const base of bases) {
      if (!base) continue;
      const stem = base.replace(/\.[cm]?jsx?$/, ""); // TypeScript's "./ai.js" means ai.ts
      const tries = [base, ...CODE_ENDINGS.flatMap((e) => [stem + e, `${base}/index${e}`])];
      const hit = tries.find((p) => paths.has(p));
      if (hit) out.add(hit);
    }
  }
  return out;
}

/**
 * A file's bytes as text: UTF-8, or UTF-16 when it starts with UTF-16's byte-order mark (Windows tools write .env
 * files that way; before M7 they had zero bytes, so they counted as binary and were skipped without a word).
 */
export function decodeText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString("utf16le");
  if (buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.from(buf.subarray(2, 2 + ((buf.length - 2) & ~1)));
    return swapped.swap16().toString("utf16le");
  }
  return buf.toString("utf8");
}

/**
 * Whether `p` (as the editor gave it) is a plain file of the project, reached without any shortcut, and not in a
 * folder Vergil skips: its project path, or null. For an edited file the walk didn't reach (a project over MAX_FILES),
 * so the safety net still checks it (M7: an edit that wrote a live key into such a file went unchecked).
 */
function directPath(root, realRoot, p) {
  try {
    const abs = resolve(root, p);
    const st = lstatSync(abs);
    if (!st.isFile()) return null; // a folder, a shortcut, a device
    const real = realpathSync(abs);
    const rel = relative(realRoot, real);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
    // The path as written must be the real one (case aside on Windows): a linked folder on the way doesn't count.
    const asWritten = relative(realRoot, resolve(realRoot, relative(root, abs)));
    const fold = (s) => (process.platform === "win32" ? s.toLowerCase() : s);
    if (fold(asWritten) !== fold(rel)) return null;
    const parts = rel.split(sep);
    if (parts.slice(0, -1).some((d) => SKIP_DIRS.has(d) || BUILD_DIRS.has(d))) return null;
    return parts.join("/");
  } catch {
    return null;
  }
}

/**
 * Reads the project at `root`. Returns { root, files, paths, notes, only, unread }:
 * - files: text files, each { path, text, lines } with `path` relative and using "/"; a file with lines longer than
 *   MAX_LINE also has `long`: [[line index, the whole line]] (check 1 looks for keys in all of it);
 * - paths: every file seen (including lock files and skipped big or binary files);
 * - notes: anything the user should know about what wasn't read;
 * - only: with `only` (the files just edited), those of them that are in the project: then every name is
 *   still listed, but only these files, the settings files the checks use (CONTEXT_FILE) and the files they
 *   import directly are read. An edited file is read only if it's a plain file of the project (listed by the walk,
 *   or, past MAX_FILES, checked directly), so a path outside the project, a shortcut or a missing file is skipped;
 * - unread: with `only`, the edited files that couldn't be read in full, each { path, why }.
 * `deadline` (a time, Date.now() style): no file is read after it, and a note says how many weren't.
 * `maxFiles` replaces MAX_FILES (tests).
 * Shortcuts (symlinks, and junctions on Windows) are never followed, so the walk can't leave the project.
 */
export async function readProject(root, { only, include, deadline = Infinity, maxFiles = only ? MAX_FILES : MAX_FULL_FILES } = {}) {
  const files = [];
  const paths = [];
  const readable = []; // [path, absolute path] of files whose text may be read
  const notes = [];
  const why = new Map(); // path -> why it wasn't read in full
  let skippedBig = 0;
  let skippedContext = 0;
  let late = 0;
  const skippedBuild = [];
  let stopped = false;
  const stack = [root];
  while (stack.length && !stopped) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue; // unreadable folder: skip it
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        if (BUILD_DIRS.has(e.name)) skippedBuild.push(relative(root, abs).split(sep).join("/") + "/");
        else if (!SKIP_DIRS.has(e.name)) stack.push(abs);
        continue;
      }
      if (!e.isFile()) continue;
      if (paths.length >= maxFiles) {
        stopped = true;
        notes.push(`Stopped after ${maxFiles} files; the rest of the project wasn't checked.`);
        break;
      }
      const path = relative(root, abs).split(sep).join("/");
      paths.push(path);
      if (!LOCK_FILES.has(e.name) && !SKIP_EXT.test(e.name) && (!include || include(path))) readable.push([path, abs]);
    }
  }

  /** Reads one file: its { path, text, lines }, or null if it's too big, binary, gone or unreadable. */
  const read = async ([path, abs], limit = MAX_FILE_BYTES) => {
    let handle;
    try {
      handle = await open(abs, OPEN_FLAGS);
      const size = (await handle.stat()).size;
      if (size > limit) {
        if (size > MAX_FILE_BYTES) {
          skippedBig++;
          why.set(path, "it's over 1 MB");
        } else skippedContext++;
        return null;
      }
      const buf = await handle.readFile();
      const text = decodeText(buf);
      if (text.slice(0, 8000).includes("\0")) {
        why.set(path, "it isn't text (binary)");
        return null;
      }
      const long = [];
      const lines = text.split(/\r?\n/).map((l, i) => {
        if (l.length <= MAX_LINE) return l;
        long.push([i, l]);
        return l.slice(0, MAX_LINE);
      });
      const file = { path, text, lines, ...(long.length && { long }) };
      if (long.length) why.set(path, `${long.length} of its lines are over ${MAX_LINE} characters, so only Vergil's check for keys read all of them`);
      files.push(file);
      return file;
    } catch {
      return null; // a file that vanished or can't be read is skipped
    } finally {
      await handle?.close().catch(() => {});
    }
  };
  /** Reads many files, a few at a time: Windows reads them about 4 times faster than one by one. Stops at the deadline. */
  const readAll = async (list, limit = MAX_FILE_BYTES) => {
    const out = [];
    let next = 0;
    const worker = async () => {
      while (next < list.length) {
        if (Date.now() > deadline) {
          late += list.length - next;
          // An edited file skipped here must be said, not counted as checked and clean (M7 code review).
          for (const [p] of list.slice(next)) why.set(p, "Vergil ran out of time before reading it");
          next = list.length;
          break;
        }
        out.push(await read(list[next++], limit));
      }
    };
    await Promise.all(Array.from({ length: Math.min(READ_AT_ONCE, list.length) }, worker));
    return out.filter(Boolean);
  };

  let onlyPaths;
  if (only) {
    const byPath = new Map(readable);
    const listed = new Set(paths);
    // A path is taken as the editor gives it, through any shortcut in it (a linked folder, a different drive
    // name), to the real file; only a file the walk listed counts, so nothing outside the project is read.
    const real = (p) => {
      try {
        return realpathSync(p);
      } catch {
        return p; // a file that doesn't exist (any more) isn't listed either
      }
    };
    const realRoot = real(root);
    const inProject = (p) => relative(realRoot, real(resolve(root, p))).split(sep).join("/");
    // Past MAX_FILES the walk stopped early, so an edited file it didn't reach is checked directly.
    if (stopped) {
      for (const p of only) {
        const path = directPath(root, realRoot, p);
        if (!path || listed.has(path)) continue;
        listed.add(path);
        paths.push(path);
        const name = path.split("/").pop();
        if (!LOCK_FILES.has(name) && !SKIP_EXT.test(name) && (!include || include(path))) {
          readable.push([path, join(realRoot, ...path.split("/"))]);
          byPath.set(path, join(realRoot, ...path.split("/")));
        }
      }
    }
    const asked = [...new Set(only.map(inProject))];
    onlyPaths = asked.filter((p) => listed.has(p));
    const skipped = only.filter((p) => !listed.has(inProject(p)));
    if (skipped.length) notes.push(`Not checked, because they aren't files Vergil checks in this project: ${skipped.join(", ")}`);
    const edited = await readAll(onlyPaths.filter((p) => byPath.has(p)).map((p) => [p, byPath.get(p)]));
    const done = new Set(edited.map((f) => f.path));
    const more = new Set();
    for (const file of edited) for (const p of importedFiles(file, listed)) more.add(p);
    for (const [p] of readable) if (CONTEXT_FILE.test(p)) more.add(p);
    // Settings and imported files are tiny in real projects; a big one (or a planted one) isn't read after an edit,
    // so the hook stays within its time limit. The full check reads it (M7 security review of the fixes).
    await readAll([...more].filter((p) => byPath.has(p) && !done.has(p)).map((p) => [p, byPath.get(p)]), CONTEXT_MAX_BYTES);
  } else {
    await readAll(readable);
  }
  if (skippedBig) notes.push(`${skippedBig} file(s) over 1 MB weren't checked.`);
  if (skippedContext) notes.push(`${skippedContext} settings or imported file(s) over 256 KB weren't read after this edit; /vergil:check reads them.`);
  if (late) notes.push(`Stopped reading to stay within the time limit; ${late} file(s) weren't checked.`);
  if (skippedBuild.length) {
    skippedBuild.sort();
    notes.push(`These folders usually hold built copies of the code and weren't checked: ${skippedBuild.map((p) => plain(p, 120, true)).join(", ")}`);
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  paths.sort();
  const unread = onlyPaths ? onlyPaths.filter((p) => why.has(p)).map((p) => ({ path: p, why: why.get(p) })) : [];
  // `complete`: every file was listed, and none was left unread for lack of time. When it's false, only what was read
  // may replace what Vergil knew (M7 code review: a partial session start forgot findings in files it never read).
  return { root, files, paths, notes, complete: !stopped && !late, ...(onlyPaths && { only: onlyPaths, unread }) };
}

/** True for files that hold settings meant to stay on this computer: .env, .env.local, .env.production… */
export function isEnvFile(path) {
  const name = path.split("/").pop();
  return /^\.env(\..+)?$/i.test(name) && !isExampleFile(path);
}

/** Test files and their data (fixtures, mocks), where made-up keys are the norm (M7 tuning: 2,063 in one repo). */
// M8: also `.clienttest.ts` and other "<kind>test" names, and tests in other languages beside the code (Rust's
// `tests.rs`, Go's `_test.go`, Python's `test_x.py`) that M7's clean copies showed as "sure" findings.
export const TEST_PATH = /(^|\/)(tests?|__tests__|__mocks__|e2e|fixtures?|mocks?|cypress|playwright)\/|\.(test|spec|cy|servertest|clienttest|unittest|e2etest|integrationtest|stories)\.[cm]?[jt]sx?$|(^|\/)test[-_][^/]*$|(^|\/)tests?\.rs$|_tests?\.rs$|_test\.go$|(^|\/)test_[^/]*\.py$|_test\.py$/i;
/** Translation files: the interface's words in many languages ("Client Secret": "…"), never keys. */
// Only inside a locales/i18n/translations folder, or a file named just translation(s).json: not, say, a cloud
// translation service's credentials file (M7 code review).
// Code translations too (src/locales/es.ts), inside such a folder only (M7 security review).
export const TRANSLATION_PATH = /(^|\/)(locales?|i18n|translations?|lang)\/(?:[^/]+\/)*[^/]*\.(?:json|[cm]?[jt]sx?)$|(^|\/)translations?\.json$/i;

/** True for example or template files, which are meant to hold placeholders, not real values. */
export function isExampleFile(path) {
  const name = path.split("/").pop().toLowerCase();
  return /[.\-_](example|sample|template|dist)($|[.\-_])/.test(name);
}
