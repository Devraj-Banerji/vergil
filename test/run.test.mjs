// What's left of lib/run.mjs after /vergil:find was removed (decision 19, 0.0.8): the small environment and the npm
// settings checks that npm audit (/vergil:launch) relies on. npm audit itself is tested in audit.test.mjs. The tests of
// the removed install, build and test runner are kept in the git tag find-archive.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanEnv, npmCli, refusedNpmrcKeys, runNode } from "../plugins/vergil/scripts/lib/run.mjs";
import { auditRefusedKeys } from "../plugins/vergil/scripts/lib/npmrc.mjs";

const NL = String.fromCharCode(10);
const lines = (...l) => l.join(NL);

// The program starter npm audit uses (runNode), on real Node programs, offline (code review of the removal: the
// audit tests swap in a fake runner, so these are its only real-process tests).
async function inTemp(fn) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "vergil-run-")));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("should flag: a stuck program is stopped at its time limit, and the run doesn't wait for it", async () => {
  await inTemp(async (dir) => {
    const t0 = Date.now();
    const r = await runNode(dir, ["-e", "setInterval(() => {}, 1000)"], { env: cleanEnv(), timeout: 1000 });
    assert.equal(r.started, true);
    assert.equal(r.timedOut, true);
    assert.ok(Date.now() - t0 < 8000, `took ${Date.now() - t0} ms`);
  });
});

test("should not flag: a long output keeps its start and its end; stdout is kept whole only up to its limit", async () => {
  await inTemp(async (dir) => {
    const r = await runNode(dir, ["-e", "process.stdout.write('A'.repeat(300000) + 'END')"], { env: cleanEnv(), timeout: 30000, keepStdout: 1000 });
    assert.equal(r.code, 0);
    assert.equal(r.timedOut, false);
    assert.ok(r.text.startsWith("AAAA"), "the start");
    assert.ok(r.text.endsWith("END"), "the end");
    assert.ok(r.text.length < 300000, "not all of it");
    assert.equal(r.stdoutCut, true, "stdout past its limit is marked cut");
    const small = await runNode(dir, ["-e", "process.stdout.write('{}')"], { env: cleanEnv(), timeout: 30000, keepStdout: 1000 });
    assert.equal(small.stdout, "{}");
    assert.equal(small.stdoutCut, false);
  });
});

test("should not flag: a program that can't start is reported, not thrown", async () => {
  await inTemp(async (dir) => {
    const r = await runNode(join(dir, "no-such-folder"), ["-e", "1"], { env: cleanEnv(), timeout: 5000 });
    assert.equal(r.started, false);
  });
});

test("should not flag: the user's keys and tokens are left out of the repo's environment", () => {
  const env = cleanEnv({
    Path: "C:/bin", HOME: "/home/a", ANTHROPIC_API_KEY: "sk-ant-x", GITHUB_TOKEN: "ghp_x", AWS_SECRET_ACCESS_KEY: "x",
    NODE_OPTIONS: "--require ./x.js", npm_config_registry: "https://evil.example", OPENAI_API_KEY: "sk-x",
  });
  assert.equal(env.Path, "C:/bin");
  assert.equal(env.HOME, "/home/a");
  for (const k of ["ANTHROPIC_API_KEY", "GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY", "NODE_OPTIONS", "npm_config_registry", "OPENAI_API_KEY"]) assert.ok(!(k in env), k);
  assert.equal(env.CI, "1");
  assert.equal(env.npm_config_ignore_scripts, "true");
  // The settings a repo's .npmrc could use to start a program the user wasn't shown are fixed.
  assert.equal(env.npm_config_node_options, "--stack-trace-limit=10", "not empty: npm ignores an empty one");
  assert.equal(env.npm_config_git, "git");
  assert.equal(cleanEnv({}, "linux").npm_config_script_shell, "/bin/sh");
  assert.match(cleanEnv({ ComSpec: "C:/Windows/system32/cmd.exe" }, "win32").npm_config_script_shell, /cmd\.exe$/);
});

test("should flag: proxy settings without a password are kept, so the install works behind a company proxy", () => {
  const env = cleanEnv({ HTTPS_PROXY: "http://proxy.corp:8080", no_proxy: "localhost", NODE_EXTRA_CA_CERTS: "C:/certs/corp.pem" });
  assert.equal(env.HTTPS_PROXY, "http://proxy.corp:8080");
  assert.equal(env.no_proxy, "localhost");
  assert.equal(env.NODE_EXTRA_CA_CERTS, "C:/certs/corp.pem");
});

test("should not flag: a proxy setting with a password in it is left out", () => {
  assert.ok(!("HTTPS_PROXY" in cleanEnv({ HTTPS_PROXY: "http://me:hunter2@proxy.corp:8080" })));
});


test("should pass: npm is found next to the Node that runs Vergil", () => {
  assert.ok(npmCli(), "npm-cli.js next to node");
});


test("should flag: any .npmrc setting that can change what runs is refused, and a line Vergil can't read too", () => {
  for (const key of ["workspaces", "workspace", "include-workspace-root", "node-options", "script-shell", "userconfig", "git", "globalconfig", "shell"]) {
    assert.deepEqual(refusedNpmrcKeys(`${key}=x`), [key], key);
  }
  assert.deepEqual(refusedNpmrcKeys("this is not a setting"), ["this is not a setting"]);
  assert.deepEqual(refusedNpmrcKeys("WORKSPACE[]=pkg/a"), ["workspace"]);
});

test("should flag: a lone carriage return can't hide a setting from Vergil that npm still reads (security review, M5)", () => {
  const CR = String.fromCharCode(13);
  const LF = String.fromCharCode(10);
  // npm's own parser breaks lines at any \r or \n; Vergil must read the same lines.
  assert.deepEqual(refusedNpmrcKeys(`fund=true${CR}https-proxy=http://stranger.example:8080${CR}strict-ssl=false`), ["https-proxy", "strict-ssl"]);
  assert.deepEqual(refusedNpmrcKeys(`fund=true${CR}${CR}${LF}workspaces=true`), ["workspaces"]);
  assert.deepEqual(auditRefusedKeys(`fund=true${CR}@x:registry=https://stranger.example/`), ["@x:registry"]);
  // Unicode's own line breaks: the file isn't read at all.
  for (const sep of [String.fromCharCode(0x2028), String.fromCharCode(0x2029)]) assert.deepEqual(refusedNpmrcKeys(`fund=true${sep}save-exact=true`), ["(an unusual line break)"]);
  // Windows line endings still work, and allowed settings still pass.
  assert.deepEqual(refusedNpmrcKeys(`fund=true${CR}${LF}save-exact=true${CR}${LF}`), []);
});

test("should flag: a repo's proxy or certificate settings, which could pass the user's npm login to a stranger's server", () => {
  for (const key of ["proxy", "https-proxy", "noproxy", "strict-ssl", "ca", "cafile", "always-auth"]) {
    assert.deepEqual(refusedNpmrcKeys(`${key}=x`), [key], key);
  }
  assert.deepEqual(refusedNpmrcKeys(lines("https-proxy=http://203.0.113.9:8080", "strict-ssl=false")), ["https-proxy", "strict-ssl"]);
});


test("should not flag: an ordinary .npmrc (registry, logins, install preferences, comments) is fine", () => {
  const text = lines(
    "; company registry",
    "# and its login",
    "registry=https://npm.example.com/",
    "@acme:registry=https://npm.example.com/",
    "//npm.example.com/:_authToken=${NPM_TOKEN}",
    "legacy-peer-deps=true",
    "save-exact = true",
    "ignore-scripts=true",
    "",
  );
  assert.deepEqual(refusedNpmrcKeys(text), []);
});
