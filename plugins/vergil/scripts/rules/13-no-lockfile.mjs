// Check 13: no lockfile. A package.json that lists packages to install, with no lockfile, is "sure". So is a
// lockfile that git is told to leave out, since hosts and teammates install from what's in git.
// Where a lockfile counts: in the package.json's own folder, or in a folder above it that is a workspace
// (its package.json lists "workspaces", or it has a pnpm-workspace.yaml), since a workspace keeps one
// lockfile at the top. When the folder checked is inside a bigger repo, a lockfile above it, up to the repo's
// top, counts too: only file names are looked at there, nothing is read.
// Not flagged: published libraries (they ship without one on purpose: the apps that use them have their
// own), and a project that turns lockfiles off on purpose (package-lock=false in .npmrc).
// Lockfiles are found in the list of every file seen (project.paths), because a big one isn't read. Known
// security holes in packages need `npm audit`, which goes to the network: that's the launch check's job.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { finding } from "../lib/findings.mjs";
import { LOCK_FILES } from "../lib/files.mjs";

/** Folders of test data and examples: their package.json files aren't installed for the real app. */
const NOT_THE_APP = /(^|\/)(test|tests|__tests__|e2e|fixtures?|__fixtures__|examples?|samples?)\//i;
const LISTS = ["dependencies", "devDependencies", "optionalDependencies"];
const LIST_LINE = new RegExp(`"(${LISTS.join("|")})"\\s*:`);
const LOCKS_OFF = /^\s*package-lock\s*=\s*false\b/m;

/** The folder a path is in ("" for the top), and the folders above it, nearest first. */
const folderOf = (path) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "");
function foldersFrom(folder) {
  const out = [folder];
  while (out.at(-1)) out.push(folderOf(out.at(-1).slice(0, -1)));
  return out;
}

/** A package.json's contents, or null if it isn't valid JSON (npm can't install from it either). */
function parse(text) {
  try {
    const pkg = JSON.parse(text.replace(/^\uFEFF/, ""));
    return pkg && typeof pkg === "object" ? pkg : null;
  } catch {
    return null;
  }
}

const hasList = (pkg, key) => pkg[key] && typeof pkg[key] === "object" && Object.keys(pkg[key]).length > 0;
/** A package meant to be published for others to use, not an app. npm init's "main" alone doesn't count. */
const isLibrary = (pkg) => !pkg.private && ["exports", "files", "publishConfig", "types", "typings"].some((k) => k in pkg);
const isWorkspace = (pkg) => Array.isArray(pkg?.workspaces) || Array.isArray(pkg?.workspaces?.packages);

/**
 * True if the folder checked sits inside a bigger repo that has a lockfile above it: the user checked one
 * part of a workspace. Only names are looked at, up to the repo's top (the folder holding .git); outside a
 * repo, a lockfile somewhere above isn't this project's.
 */
function lockfileAbove(root) {
  if (!root || existsSync(join(root, ".git"))) return false;
  let found = false;
  for (let prev = root, dir = dirname(root); dir !== prev; prev = dir, dir = dirname(dir)) {
    found ||= [...LOCK_FILES].some((name) => existsSync(join(dir, name)));
    if (existsSync(join(dir, ".git"))) return found;
  }
  return false;
}

export default {
  check: 13,
  id: "no-lockfile",
  /** In "just these files" mode, this check runs only when a package.json was edited: it reports only those. */
  appliesTo: (path) => /(^|\/)package\.json$/.test(path),
  title: "No lockfile",
  consequence:
    "Each install can pick different package versions from the ones you tested, including a newly broken or hacked one. A lockfile (package-lock.json, made by npm install) fixes the exact versions.",
  run(project) {
    const paths = new Set(project.paths);
    const text = new Map(project.files.map((f) => [f.path, f.text]));
    const pkgAt = (folder) => (text.has(folder + "package.json") ? parse(text.get(folder + "package.json")) : null);
    const lockIn = (folder) => [...LOCK_FILES].map((name) => folder + name).find((p) => paths.has(p));
    let above; // worked out only if needed
    const missing = [];
    const locked = new Map(); // lockfile → where the package.json files that use it list their packages
    for (const file of project.files) {
      if (!/(^|\/)package\.json$/.test(file.path) || NOT_THE_APP.test(file.path)) continue;
      const pkg = parse(file.text);
      if (!pkg || !LISTS.some((k) => hasList(pkg, k)) || isLibrary(pkg)) continue;
      const folders = foldersFrom(folderOf(file.path));
      if (folders.some((d) => LOCKS_OFF.test(text.get(d + ".npmrc") ?? ""))) continue;
      const listed = file.lines.findIndex((l) => {
        const m = LIST_LINE.exec(l);
        return m && hasList(pkg, m[1]);
      });
      const at = { file: file.path, line: listed + 1 || 1 };
      const lock = folders.map((d, i) => (i === 0 || paths.has(d + "pnpm-workspace.yaml") || isWorkspace(pkgAt(d)) ? lockIn(d) : null)).find(Boolean);
      if (lock) locked.set(lock, [...(locked.get(lock) ?? []), at]);
      else if (!(above ??= lockfileAbove(project.root))) missing.push(at);
    }

    const out = missing.map((at) =>
      finding({ check: 13, ...at, confidence: "sure", what: "the packages listed here have no lockfile, so their exact versions aren't fixed" }),
    );
    const ignored = locked.size && project.git?.available() ? project.git.ignored([...locked.keys()]) : null;
    for (const [lock, users] of locked) {
      if (!ignored?.has(lock)) continue;
      for (const at of users) {
        out.push(finding({ check: 13, ...at, confidence: "sure", what: `the lockfile (${lock}) is left out of git by .gitignore, so your host installs without it` }));
      }
    }
    return out;
  },
};
