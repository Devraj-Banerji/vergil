// Vergil's records in the user's project: .vergil/state.json, the only place Vergil writes (docs/PLAN.md
// section 7). It holds what Vergil already knows about (so the safety net only speaks about new problems),
// the findings the user silenced, and the session in which Vergil last said it couldn't check.
// The folder is in the user's project, so it's untrusted like their code: a repo could ship its own .vergil/,
// for example with findings marked as silenced before they exist. So the records carry a stamp made from the
// project folder's place and this computer's name, which a repo can't know: records without the right stamp count
// as empty. They are never written through a shortcut, and anything odd in them counts as empty too.
// Node built-ins only.
import { lstatSync, mkdirSync, openSync, readSync, closeSync, fstatSync, writeFileSync, renameSync, rmSync, constants } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { hostname, homedir } from "node:os";
import { CONFIDENCE } from "./findings.mjs";

export const STATE_DIR = ".vergil";
/** 2 since M7: ids grew from 6 to 16 characters. Records of version 1 count as none (a first run). */
export const STATE_VERSION = 2;
/** A bigger state file than this isn't read (it counts as empty), so a planted file can't slow Vergil down. */
export const MAX_STATE_BYTES = 1024 * 1024;
/** At most this many known findings, and silenced ones, are kept. */
const MAX_KNOWN = 5000;
const MAX_QUIET = 1000;
/** Records keep 16 hex characters (64 bits); people see the first 6 (M7 security review: 6 alone could be forged). */
const ID = /^[0-9a-f]{16}$/;
const CODE = /^[0-9a-f]{6}$/;
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
/** Windows briefly locks a file another program has open; moving the new file into place is retried. */
const BUSY = new Set(["EPERM", "EACCES", "EBUSY"]);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const GITIGNORE ="# Vergil's own records, kept on this computer only.\n*\n";

/**
 * A finding's id, the same every time (its first 6 characters are the code people see, codeOf): the check, the file, what was found, how sure, the old commit
 * for one, and `nth` when the same thing is found more than once in a file (0 for the first, 1 for the
 * second…). The line isn't part of it, so moving code around doesn't make a known problem look new, but a
 * second key of the same kind in the same file does count as new.
 */
export function findingId(f, nth = 0) {
  const key = `${f.check}|${f.file}|${f.what}|${f.confidence}|${f.commit ?? ""}${nth ? `|${nth}` : ""}`;
  return createHash("sha1").update(key).digest("hex").slice(0, 16);
}

/** The codes of a list of findings, in order, counting repeats in the order the list has them (by line). */
export function findingIds(findings) {
  const seen = new Map();
  return findings.map((f) => {
    const key = `${f.check}|${f.file}|${f.what}|${f.confidence}|${f.commit ?? ""}`;
    const nth = seen.get(key) ?? 0;
    seen.set(key, nth + 1);
    return findingId(f, nth);
  });
}

/** What the records keep about a finding. */
export const knownEntry = (f) => ({ check: f.check, file: f.file, confidence: f.confidence, ...(f.commit && { old: true }) });

/**
 * Records what was found in `files` (the files just checked), replacing what was known about them; `files`
 * null means every file of the project as it is now (session start). Kept: findings in old commits (the
 * safety net doesn't read those) and findings of checks that couldn't run this time (`failed`), so they
 * don't come back as new once the check works again.
 */
export function remember(state, files, findings, failed = []) {
  const checked = files && new Set(files);
  const crashed = new Set(failed);
  for (const [id, k] of Object.entries(state.known)) {
    if (!k.old && !crashed.has(k.check) && (!checked || checked.has(k.file))) delete state.known[id];
  }
  const ids = findingIds(findings);
  findings.forEach((f, i) => (state.known[ids[i]] = knownEntry(f)));
}

export const isId = (s) => typeof s === "string" && ID.test(s);
/** The short code people see and type for a finding: the first 6 characters of its id. */
export const codeOf = (id) => id.slice(0, 6);
/** Whether `s` has the shape of a short code (what /vergil:quiet takes). */
export const isCode = (s) => typeof s === "string" && CODE.test(s);

/** Said when .vergil can't be written (a repo may ship it as a shortcut): checks go on, records can't be kept. */
export const NO_RECORDS =
  "Vergil can't keep its records here (the project's .vergil folder is a shortcut or not a plain folder), so it may repeat warnings. Deleting .vergil fixes that.";

/**
 * The stamp for records made in this project folder on this computer: a short code made from the folder's
 * full path, the computer's name and the user's home folder (none of them written down). A cloned or
 * downloaded repo is somewhere else, so records it ships don't match. The computer's name matters where
 * paths are the same for everyone (online workspaces, Docker's /app): there it is random. Moving the folder
 * or renaming the computer starts the records again, which only means one more line at the next session start.
 */
export function placeOf(root) {
  const fold = (s) => (process.platform === "win32" ? s.toLowerCase() : s);
  return createHash("sha1").update(`vergil-place|${fold(root)}|${fold(hostname())}|${fold(homedir())}`).digest("hex").slice(0, 12);
}

export function emptyState() {
  return { version: STATE_VERSION, known: {}, quiet: [], errorSession: null };
}

/** What lstat says about a path: "missing", "dir", "file" or "other" (a shortcut, a junction, a device…). */
function kind(path) {
  try {
    const s = lstatSync(path);
    return s.isSymbolicLink() ? "other" : s.isDirectory() ? "dir" : s.isFile() ? "file" : "other";
  } catch (err) {
    return err?.code === "ENOENT" ? "missing" : "other";
  }
}

/** Keeps only well-formed entries; anything else is dropped. Null if these aren't Vergil's own records for this folder. */
function clean(raw, root) {
  const state = emptyState();
  if (!raw || typeof raw !== "object" || raw.version !== STATE_VERSION || raw.place !== placeOf(root)) return null;
  if (raw.known && typeof raw.known === "object" && !Array.isArray(raw.known)) {
    for (const [id, k] of Object.entries(raw.known)) {
      if (!isId(id) || !k || typeof k !== "object") continue;
      if (!Number.isInteger(k.check) || typeof k.file !== "string" || !CONFIDENCE.includes(k.confidence)) continue;
      state.known[id] = { check: k.check, file: k.file, confidence: k.confidence, ...(k.old === true && { old: true }) };
    }
  }
  if (Array.isArray(raw.quiet)) state.quiet = [...new Set(raw.quiet.filter(isId))].slice(-MAX_QUIET);
  if (typeof raw.errorSession === "string" && raw.errorSession.length <= 200) state.errorSession = raw.errorSession;
  if (raw.partly === true) state.partly = true;
  const told = raw.told;
  if (told && typeof told.session === "string" && told.session.length <= 200 && Array.isArray(told.items)) {
    state.told = { session: told.session, items: told.items.filter((s) => typeof s === "string" && s.length <= 1000).slice(-100) };
  }
  return state;
}

/**
 * Reads the project's records. Returns { state, writable, found }: `writable` is false when .vergil or its
 * state file is a shortcut or something other than a plain folder and file, so Vergil must not write there;
 * `found` is true only when Vergil's own records for this folder were read (not on a first run, and not for
 * records a repo shipped).
 */
export function readState(root) {
  const dir = join(root, STATE_DIR);
  const file = join(dir, "state.json");
  const dirKind = kind(dir);
  if (dirKind === "missing") return { state: emptyState(), writable: true, found: false };
  if (dirKind !== "dir") return { state: emptyState(), writable: false, found: false };
  const fileKind = kind(file);
  if (fileKind === "missing") return { state: emptyState(), writable: true, found: false };
  if (fileKind !== "file") return { state: emptyState(), writable: false, found: false };
  let fd;
  try {
    fd = openSync(file, OPEN_FLAGS);
    const size = fstatSync(fd).size;
    if (size > MAX_STATE_BYTES) return { state: emptyState(), writable: true, found: false };
    const buf = Buffer.alloc(size);
    let got = 0;
    while (got < size) {
      const n = readSync(fd, buf, got, size - got, got);
      if (!n) break;
      got += n;
    }
    const state = clean(JSON.parse(buf.subarray(0, got).toString("utf8")), root);
    return { state: state ?? emptyState(), writable: true, found: Boolean(state) };
  } catch {
    return { state: emptyState(), writable: true, found: false }; // unreadable or not JSON: start again
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Saves the records: into a new file first, then moved into place, so a half-written file is never read.
 * Also leaves a .gitignore inside .vergil, so the user's git never picks up these records and their own
 * .gitignore is never touched. Returns false, writing nothing, if .vergil isn't a plain folder.
 */
export function writeState(root, state) {
  const dir = join(root, STATE_DIR);
  try {
    if (kind(dir) === "missing") mkdirSync(dir);
    if (kind(dir) !== "dir") return false;
    const file = join(dir, "state.json");
    const fileKind = kind(file);
    if (fileKind !== "missing" && fileKind !== "file") return false;
    const ignore = join(dir, ".gitignore");
    if (kind(ignore) === "missing") writeFileSync(ignore, GITIGNORE, { flag: "wx" });
    const ids = Object.keys(state.known).slice(-MAX_KNOWN); // the newest are added last
    const out = {
      version: STATE_VERSION,
      place: placeOf(root),
      known: Object.fromEntries(ids.map((id) => [id, state.known[id]])),
      quiet: state.quiet.slice(-MAX_QUIET),
      errorSession: state.errorSession,
      ...(state.told && { told: state.told }),
      ...(state.partly && { partly: true }),
    };
    const temp = join(dir, `state.${process.pid}.${Date.now()}.tmp`);
    try {
      writeFileSync(temp, JSON.stringify(out) + "\n", { flag: "wx" });
      for (let tries = 1; ; tries++) {
        try {
          renameSync(temp, file);
          break;
        } catch (err) {
          if (tries >= 5 || !BUSY.has(err?.code)) throw err;
          pause(15 * tries);
        }
      }
    } catch (err) {
      rmSync(temp, { force: true });
      throw err;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads the records again, applies `change` to them and saves them, so two edits checked at the same time
 * don't undo each other's records (the time between reading and saving is a few milliseconds). Nothing is
 * written if nothing changed, so a clean edit in a new project leaves no .vergil folder. Returns false if
 * the records couldn't be saved.
 */
export function updateState(root, change) {
  const { state, writable } = readState(root);
  if (!writable) return false;
  const before = JSON.stringify(state);
  change(state);
  return JSON.stringify(state) === before || writeState(root, state);
}
