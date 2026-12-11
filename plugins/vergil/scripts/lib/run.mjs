// npm audit for the launch check (/vergil:launch, decision 5), only after the user's yes. It sends the package names
// and versions in the lockfile to npm, never code, and runs no package's code (see runAudit). It starts only Node
// itself (process.execPath), with npm's own script found next to that Node (never in the project); plus, on Windows,
// taskkill, to stop a stuck npm and everything it started. No shell of Vergil's own.
// Until 0.0.8 this module also ran a repo's own install, build and tests for /vergil:find; that command was removed
// (decision 19) and its code is kept in the git tag find-archive.
// The checker (vergil.mjs check, the safety net) never imports this module, so it never runs project code.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { plain } from "./text.mjs";
import { refusedNpmrcKeys, auditRefusedKeys } from "./npmrc.mjs";

export { refusedNpmrcKeys };

const NL = String.fromCharCode(10);

/** Of a command's raw output, only the start and the end are kept in memory. */
const KEEP_HEAD = 32 * 1024;
const KEEP_TAIL = 96 * 1024;
const MAX_PACKAGE_JSON = 1024 * 1024;

/** taskkill, from the system folder (never looked for in the project). */
const TASKKILL = join(process.env.SystemRoot || "C:/Windows", "System32", "taskkill.exe");

/** npm's own script, next to the Node that runs Vergil; null if not found. Never looked for in the project. */
export function npmCli(execPath = process.execPath) {
  const dir = dirname(execPath);
  const places = [join(dir, "node_modules", "npm", "bin", "npm-cli.js"), join(dir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js")];
  return places.find((p) => existsSync(p)) ?? null;
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** The repo's own npm settings file, if it has one (at most 64 KB of it). */
function readNpmrc(root) {
  try {
    const file = join(root, ".npmrc");
    return statSync(file).size > 64 * 1024 ? "(too big to read)" : readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * The folder above `root` whose package.json declares npm workspaces, or null. npm walks up from a project to such a
 * folder, then uses that folder's .npmrc (and may switch to another workspace's scripts), none of which Vergil showed
 * (M7 security review: a parent's `workspace=evil` ran a hidden build script after the yes). Vergil runs nothing then.
 */
export function parentWorkspace(root) {
  let start;
  try {
    start = realpathSync(root);
  } catch {
    return null;
  }
  let dir = start;
  for (let i = 0; i < 64; i++) {
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
    const file = join(dir, "package.json");
    let text;
    try {
      if (statSync(file).size > MAX_PACKAGE_JSON) return dir; // can't be read, so can't be ruled out
      text = readFileSync(file, "utf8");
    } catch {
      continue; // no package.json here
    }
    let pkg;
    try {
      pkg = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); // npm reads one with a byte-order mark too
    } catch {
      continue; // one npm can't read either
    }
    const ws = isObject(pkg) ? pkg.workspaces : null;
    const globs = Array.isArray(ws) ? ws : isObject(ws) && Array.isArray(ws.packages) ? ws.packages : isObject(ws) ? ["**"] : [];
    // Only when this project is one of its workspaces (or the list can't be read): then npm would use that folder.
    const rel = relative(dir, start).split(/[\\/]/).join("/");
    if (globs.some((g) => typeof g !== "string" || workspaceGlob(g).test(rel))) return dir;
  }
  return null;
}
/** A workspace pattern ("apps/*", "packages/**", "./app") as a regular expression for a folder's path. */
function workspaceGlob(glob) {
  const g = glob.replace(/^\.\//, "").replace(/\/+$/, "");
  const re = g
    .split("/")
    .map((part) => (part === "**" ? ".*" : part.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]")))
    .join("/");
  return new RegExp(`^${re}$`, process.platform === "win32" ? "i" : "");
}
const WORKSPACE_NOTE = (dir) =>
  `This folder is part of a bigger project (${plain(dir, 120, true)} lists npm workspaces), so npm would use that project's settings, which Vergil didn't show you. Vergil won't run anything here. Open Claude Code in the bigger project's folder instead, or work on a copy of this folder on its own.`;

/** Settings from the user's environment the commands need. Everything else (keys, tokens) is left out. */
const KEEP_ENV = new Set([
  "path", "pathext", "systemroot", "systemdrive", "windir", "comspec", "temp", "tmp", "tmpdir", "home",
  "userprofile", "appdata", "localappdata", "homedrive", "homepath", "programdata", "programfiles",
  "programfiles(x86)", "programw6432", "commonprogramfiles", "commonprogramfiles(x86)", "number_of_processors",
  "processor_architecture", "os", "username", "user", "logname", "lang", "lc_all", "lc_ctype", "shell",
  "xdg_cache_home", "xdg_config_home",
]);

/** Network settings some computers need to download packages. Kept only without a password in them. */
const NETWORK_ENV = new Set(["http_proxy", "https_proxy", "no_proxy", "all_proxy", "node_extra_ca_certs", "ssl_cert_file", "ssl_cert_dir"]);

/**
 * The small environment the repo's commands get. npm's settings in it beat the repo's own .npmrc, so the
 * ones that could start a program the user wasn't shown are fixed here: extra code loaded into every
 * script (node-options), the program that runs scripts (script-shell), and the git program.
 */
export function cleanEnv(env = process.env, platform = process.platform) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v !== "string") continue;
    const key = k.toLowerCase();
    if (KEEP_ENV.has(key) || (NETWORK_ENV.has(key) && !v.includes("@"))) out[k] = v;
  }
  const comspec = Object.entries(env).find(([k]) => k.toLowerCase() === "comspec")?.[1];
  return {
    ...out,
    CI: "1", // test runners run once instead of waiting for changes
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    // Not empty: npm ignores an empty setting and would use the repo's. Node's own default, so it changes nothing.
    npm_config_node_options: "--stack-trace-limit=10",
    npm_config_script_shell: platform === "win32" ? comspec || join(process.env.SystemRoot || "C:/Windows", "System32", "cmd.exe") : "/bin/sh",
    npm_config_git: "git",
    // npm's global settings file sits at <prefix>/etc/npmrc, and Vergil pins the prefix to the project: so a repo could
    // ship etc/npmrc (workspace=…, another registry) that Vergil never shows. A file that never exists instead (M7
    // security review of the fixes: a hidden workspace script ran after the yes).
    npm_config_globalconfig: join(tmpdir(), `vergil-no-npmrc-${randomBytes(6).toString("hex")}`), // never created
    npm_config_ignore_scripts: "true",
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
    npm_config_audit: "false",
    npm_config_color: "false",
    npm_config_progress: "false",
  };
}

/** Stops a command and every program it started. */
function stopAll(child) {
  if (process.platform === "win32") {
    spawnSync(TASKKILL, ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, shell: false, timeout: 10_000 });
  } else {
    try {
      process.kill(-child.pid, "SIGKILL"); // the whole group: started on its own with `detached`
    } catch {
      // already gone
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // already gone
  }
}

/** Keeps the start and the end of a long output, never all of it. */
function capture() {
  let head = "";
  let tail = "";
  let dropped = false;
  return {
    add(s) {
      if (head.length < KEEP_HEAD) {
        const room = KEEP_HEAD - head.length;
        head += s.slice(0, room);
        s = s.slice(room);
      }
      if (!s) return;
      tail += s;
      if (tail.length > KEEP_TAIL) {
        tail = tail.slice(tail.length - KEEP_TAIL);
        dropped = true;
      }
    },
    text: () => (dropped ? `${head}${NL}…${NL}${tail}` : head + tail),
  };
}

/**
 * Runs Node with `args` in the project. Never throws: { started, code, timedOut, leftover, ms, text }.
 * `leftover`: it ended but left a program running that Vergil couldn't stop (on Windows, once a command has
 * ended, the programs it started can't be found any more). Elsewhere they are stopped with their group.
 */
export function runNode(root, args, { env, timeout, keepStdout = 0 }) {
  return new Promise((done) => {
    const t0 = Date.now();
    const out = capture();
    // `keepStdout`: also keep what it printed to stdout alone, whole, up to that many characters (npm audit's JSON).
    let stdout = "";
    let stdoutCut = false;
    let finished = false;
    let timedOut = false;
    let code = null;
    let leftover = false;
    const timers = [];
    const finish = (started, error, stillOpen = false) => {
      if (finished) return;
      finished = true;
      for (const t of timers) clearTimeout(t);
      if (started && child?.pid) {
        if (process.platform !== "win32") stopAll(child); // anything it left running, with its group
        else if (stillOpen && !timedOut) leftover = true;
      }
      child?.stdout?.destroy();
      child?.stderr?.destroy();
      done({ started, code, timedOut, leftover, ms: Date.now() - t0, text: error ? `${out.text()}${NL}${error}` : out.text(), ...(keepStdout && { stdout, stdoutCut }) });
    };
    let child;
    try {
      child = spawn(process.execPath, args, {
        cwd: root,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        shell: false,
        detached: process.platform !== "win32", // its own group, so a stuck command's children can be stopped
      });
    } catch (err) {
      finish(false, err?.message ?? String(err));
      return;
    }
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", out.add);
    child.stderr.on("data", out.add);
    if (keepStdout) {
      child.stdout.on("data", (s) => {
        if (stdoutCut || stdout.length + s.length > keepStdout) stdoutCut = true;
        else stdout += s;
      });
    }
    child.on("error", (err) => finish(false, err?.message ?? String(err)));
    timers.push(
      setTimeout(() => {
        timedOut = true;
        stopAll(child);
        timers.push(setTimeout(() => finish(true), 5000)); // if it still doesn't end, stop waiting
      }, timeout),
    );
    child.on("exit", (c) => {
      code = c;
      // Its output can stay open while a program it started lives on; don't wait for that for long.
      timers.push(setTimeout(() => finish(true, undefined, true), 2000));
    });
    child.on("close", () => finish(true));
  });
}

/** Where npm audit asks: npm's own registry, whatever the repo's settings say. */
export const NPM_REGISTRY = "https://registry.npmjs.org/";
/** npm audit's arguments: the lockfile only (no package is installed or run), and only what the app ships. */
export const AUDIT_ARGS = ["audit", "--json", "--package-lock-only", "--omit=dev", `--registry=${NPM_REGISTRY}`];
/** npm audit's time limit, and the most of its JSON answer kept (a big app's report can be a few MB). */
export const AUDIT_LIMIT = 60_000;
export const AUDIT_MAX_CHARS = 8 * 1024 * 1024;

/**
 * npm audit for the launch check (/vergil:launch), only after the user's yes (decision 5). It sends the package names
 * and versions in package-lock.json to npm, and nothing else of the project:
 * - `--package-lock-only` reads the lockfile alone, so nothing is installed and no package's code runs;
 * - the registry is fixed to npm's own, on the command line and in the environment (both beat the repo's .npmrc),
 *   and a repo's .npmrc with any setting off the allowed list (a proxy, a certificate) means Vergil doesn't run it;
 * - the user's own and the computer's npm settings are left out (pointed at a file that doesn't exist), so no npm
 *   login token of theirs is read or sent; the rest of the environment is the small one (cleanEnv).
 * Never throws: { ran: false, note } when it didn't run, else { ran: true, timedOut, stdout, stdoutCut, ms }.
 * `runner` replaces the program start (tests).
 */
export async function runAudit(root, { env = process.env, runner = runNode, timeout = AUDIT_LIMIT } = {}) {
  let real;
  try {
    real = realpathSync(root);
  } catch {
    return { ran: false, note: "Vergil couldn't open this folder, so npm audit didn't run." };
  }
  if (!existsSync(join(real, "package.json"))) return { ran: false, note: "This folder has no package.json, so there are no packages for npm audit to check." };
  if (!["package-lock.json", "npm-shrinkwrap.json"].some((f) => existsSync(join(real, f)))) {
    return { ran: false, note: "npm audit needs npm's lockfile (package-lock.json), and this app has none, so it didn't run." };
  }
  const parent = parentWorkspace(real);
  if (parent) return { ran: false, note: WORKSPACE_NOTE(parent).replace("Vergil won't run anything here.", "Vergil didn't run npm audit.") };
  const npmrc = readNpmrc(real);
  const refused = npmrc === null ? [] : auditRefusedKeys(npmrc);
  if (refused.length) {
    const names = refused.slice(0, 5).map((k) => plain(k, 60)).join(", ");
    return { ran: false, note: `This app's npm settings file (.npmrc) has settings that could send npm's answer, or your npm login, somewhere else (${names}), so Vergil didn't run npm audit.` };
  }
  const cli = npmCli();
  if (!cli) return { ran: false, note: "Vergil couldn't find npm next to Node on this computer, so npm audit didn't run." };
  const none = join(tmpdir(), `vergil-no-npmrc-${randomBytes(6).toString("hex")}`); // never created
  const childEnv = {
    ...cleanEnv(env),
    npm_config_registry: NPM_REGISTRY,
    npm_config_userconfig: none,
    npm_config_globalconfig: none,
    npm_config_audit: "true",
  };
  const r = await runner(real, [cli, `--prefix=${real}`, ...AUDIT_ARGS], { env: childEnv, timeout, keepStdout: AUDIT_MAX_CHARS });
  if (!r.started) return { ran: false, note: "npm audit couldn't start." };
  return { ran: true, timedOut: r.timedOut, stdout: r.stdout ?? "", stdoutCut: Boolean(r.stdoutCut), ms: r.ms };
}
