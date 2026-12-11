// M8: the false "sure" findings M7's clean copies showed (docs/BENCHMARKS.md), each fixed and tested both ways, with
// shapes like the ones seen there. Made-up code, written here.
import { test } from "node:test";
import assert from "node:assert/strict";
import key from "../../plugins/vergil/scripts/rules/01-secret-in-code.mjs";
import env from "../../plugins/vergil/scripts/rules/02-env-in-git.mjs";
import logs from "../../plugins/vergil/scripts/rules/11-secrets-in-logs.mjs";
import safety from "../../plugins/vergil/scripts/rules/12-safety-switch-off.mjs";
import { TEST_PATH } from "../../plugins/vergil/scripts/lib/files.mjs";
import { project, fakeGit } from "../helpers/project.mjs";
import { rand } from "../helpers/sample.mjs";

const NL = String.fromCharCode(10);
const lines = (...l) => l.join(NL);
const run = (rule, files, git) => rule.run(project(files, git)).map((f) => [f.file, f.line, f.confidence]);

test("test files in other shapes and languages count as tests; files that only sound alike don't", () => {
  for (const p of ["ai-gateway/src/providers/outbound/tests.rs", "src/auth/verify.servertest.ts", "web/eval.clienttest.ts", "pkg/store_test.go", "app/test_views.py", "app/views_test.py", "src/lib/test.rs"]) {
    assert.ok(TEST_PATH.test(p), p);
  }
  for (const p of ["src/attestation.ts", "lib/latest.ts", "src/contest/route.ts", "src/testimonials.tsx", "server/tests_helper_config.rs.bak"]) {
    assert.ok(!TEST_PATH.test(p), p);
  }
});

test("check 1: 'user:pass' in a web address is a stand-in; a real-looking password stays sure", () => {
  assert.deepEqual(run(key, { "src/a.ts": 'const u = "https://user:pass@eu.openrouter.ai/api/v1";' }), []);
  const real = `const u = "postgres://admin:${rand("pw", 14)}9@db.acme-prod.io:5432/app";`;
  assert.deepEqual(run(key, { "src/db.ts": real }), [["src/db.ts", 1, "sure"]]);
});

test("check 1: a private key in a test file is 'likely'; outside tests it stays 'sure'", () => {
  const body = "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg" + rand("pem", 40);
  const pem = lines("const k = `-----BEGIN PRIVATE KEY-----", body, "-----END PRIVATE KEY-----`;");
  assert.deepEqual(run(key, { "web/src/auth/verifier.servertest.ts": pem }), [["web/src/auth/verifier.servertest.ts", 1, "likely"]]);
  assert.deepEqual(run(key, { "web/src/auth/verifier.ts": pem }), [["web/src/auth/verifier.ts", 1, "sure"]]);
});

test("check 2: a saved .env.test asks to confirm, unless its key is live; a saved .env.staging stays sure", () => {
  const made = `SLACK_CLIENT_SECRET=${rand("slack", 32)}`;
  const live = `STRIPE_SECRET_KEY=sk_live_${rand("sk", 24)}`;
  const git = fakeGit({ tracked: [".env.test", ".env.ci", ".env.staging"] });
  const found = run(env, { ".env.test": lines("NODE_ENV=test", made), ".env.ci": lines("CI=1", live), ".env.staging": lines("NODE_ENV=production", made) }, git);
  assert.deepEqual(found.sort(), [[".env.ci", 2, "sure"], [".env.staging", 2, "sure"], [".env.test", 2, "confirm"]]);
  // Without git, a .env.test missing from .gitignore asks to confirm too (M8 code review), and another .env is "likely".
  assert.deepEqual(run(env, { ".env.test": made, ".env.production": made }).sort(), [[".env.production", 1, "likely"], [".env.test", 1, "confirm"]]);
});

test("security review (M8): served routes named test-… or under mock/ are checked; provider keys in .env.ci stay sure; isDev is only likely", () => {
  const body = lines("export default function handler(req, res) {", "  console.log(process.env.STRIPE_SECRET_KEY);", "}");
  for (const p of ["pages/api/test-email.ts", "pages/api/mock/x.ts", "routes/test_payments.js", "src/server/fixtures/route.ts"]) {
    assert.deepEqual(run(logs, { [p]: body }), [[p, 2, "sure"]], p);
  }
  const git = fakeGit({ tracked: [".env.ci", ".env.test"] });
  const ghp = `GITHUB_TOKEN=ghp_${rand("gh", 36)}`;
  assert.deepEqual(run(env, { ".env.ci": ghp }, git), [[".env.ci", 1, "sure"]], "a provider's own format is real anywhere");
  assert.deepEqual(run(env, { ".env.test": `STRIPE_SECRET_KEY=sk_test_${rand("sk", 24)}` }, git), [[".env.test", 1, "confirm"]], "a test-mode key in test settings");
  const login = { "server/login.ts": lines('const isDev = process.env.NODE_ENV !== "production";', "export function go(email, password) {", "  if (isDev) {", '    console.log("login attempt", email, password);', "  }", "}") };
  assert.deepEqual(run(logs, login), [["server/login.ts", 4, "likely"]]);
});

test("made-up test values in plain words are stand-ins; random ones after 'test-' aren't (M8 code review)", () => {
  assert.deepEqual(run(env, { ".env.staging": "SLACK_VERIFICATION_TOKEN=test-token-123" }, fakeGit({ tracked: [".env.staging"] })), []);
  for (const value of ["test-Xk29aQ81mZp", `test_${rand("t", 28)}`]) {
    assert.equal(run(env, { ".env.staging": `SLACK_VERIFICATION_TOKEN=${value}` }, fakeGit({ tracked: [".env.staging"] })).length, 1, value);
  }
  assert.deepEqual(run(key, { "src/db.ts": 'const u = "postgres://app:test-Xk29aQ81mZp@db.acme-prod.io/app";' }), [["src/db.ts", 1, "sure"]]);
});

test("Go files ending _tests.go are app code, only _test.go is a test (M8 code review)", () => {
  assert.ok(TEST_PATH.test("pkg/store_test.go"));
  assert.ok(!TEST_PATH.test("pkg/store_tests.go"));
});

test("check 11 (M8 code review): the strongest name decides; values in brackets and joined tokens still count", () => {
  const f = (body) => ({ "lib/x.ts": lines("export function go(cookie, apiKey, token, secret, h, p, ok) {", body, "}") });
  for (const body of ["  console.log('x', cookie, apiKey);", "  console.log(token, secret);", "  console.log(`key=[${apiKey}]`);", "  console.log(`jwt ${h}.${p}.${secret}`);", "  console.log('t', !ok?secret:'');"]) {
    assert.deepEqual(run(logs, f(body)), [["lib/x.ts", 2, "sure"]], body);
  }
  assert.deepEqual(run(logs, f("  console.log(`token [${token}]`);")), [["lib/x.ts", 2, "likely"]], "a bare token in brackets is still flagged");
});

test("check 11 (M8 code review): NODE_ENV !== 'production' isn't dev-only; 'authors' isn't about signing in; test files aren't read", () => {
  const prodGuard = { "server/reset.ts": lines("export function go(token) {", '  if (process.env.NODE_ENV !== "production") {', "    console.info(`Reset link for ${token}`);", "  }", "}") };
  assert.deepEqual(run(logs, prodGuard), [["server/reset.ts", 3, "likely"]], "a bare token, now judged like any other log");
  const authors = { "lib/authors/import.ts": lines("export function go(coupon) {", "  console.error(`Link not found for ${coupon.token}`);", "}") };
  assert.deepEqual(run(logs, authors), [["lib/authors/import.ts", 2, "likely"]]);
  assert.deepEqual(run(logs, { "web/src/auth/verifier.servertest.ts": "console.log(token);" }), []);
});

test("check 11: presence checks with ?., field names, a setting's name and token types aren't the secret", () => {
  const f = (body) => ({ "server/openid/session.ts": lines("export function go(res, tokens, response, token, apiKey) {", body, "}") });
  for (const body of [
    "  logger.debug('stored', { responseAvailable: !!res, headersSent: !!res?.headersSent, hasCookieWriter: typeof res?.cookie === 'function' });",
    "  logger.debug('reused', { has_id_token: Boolean(tokens?.idToken) });",
    "  logger.debug('created auth token', { authTokenKeys: Object.keys(response.authToken ?? {}) });",
    "  console.log('Token available:', { hasToken: !!token.access_token, tokenType: token.token_type });",
    "  logger.warn(`Ignoring webSearch.${apiKey} from the user layer`);",
  ]) {
    assert.deepEqual(run(logs, f(body)), [], body);
  }
  // Still caught: the value itself.
  assert.deepEqual(run(logs, f("  logger.debug('reused', { idToken: tokens?.idToken });")), [["server/openid/session.ts", 2, "sure"]]);
  assert.deepEqual(run(logs, f("  logger.warn(`Using key=${apiKey}`);")), [["server/openid/session.ts", 2, "sure"]]);
  assert.deepEqual(run(logs, f("  console.log('t', token.access_token);")), [["server/openid/session.ts", 2, "sure"]]);
});

test("check 11: a bare 'token' is sure only about signing in; a lock's or a coupon's is likely", () => {
  const agents = { "api/server/controllers/agents/resume.js": lines("async function seal(token) {", "  logger.error(`Resumed turn fence ${token} was not sealed`);", "}") };
  assert.deepEqual(run(logs, agents), [["api/server/controllers/agents/resume.js", 2, "likely"]]);
  const coupon = { "lib/rewards/import.ts": lines("export function go(coupon) {", "  console.error(`Link not found for coupon ${coupon.token}`);", "}") };
  assert.deepEqual(run(logs, coupon), [["lib/rewards/import.ts", 2, "likely"]]);
  // About signing in: the object, the message or the file says so.
  for (const [file, body] of [
    ["lib/rewards/import.ts", "  console.log('saved', session.token);"],
    ["lib/rewards/import.ts", "  console.log(`Login link token ${token}`);"],
    ["server/auth/magic.ts", "  console.log(`made ${token}`);"],
  ]) {
    assert.deepEqual(run(logs, { [file]: lines("export function go(session, token) {", body, "}") }), [[file, 2, "sure"]], body);
  }
  // A password or an access token is never only "likely".
  assert.deepEqual(run(logs, { "lib/x.ts": lines("export function go(accessToken) {", "  console.log(accessToken);", "}") }), [["lib/x.ts", 2, "sure"]]);
});

test("check 11: a log that runs only on a developer's computer asks to confirm; any other guard doesn't change it", () => {
  const guarded = (cond) => ({ "app/api/user/set-password/route.ts": lines("export async function POST(token) {", `  if (${cond}) {`, '    console.info("Password reset URL:", `${APP}/auth/reset-password/${token}`);', "  }", "}") });
  assert.deepEqual(run(logs, guarded('process.env.NODE_ENV === "development"')), [["app/api/user/set-password/route.ts", 3, "confirm"]]);
  // A guard by a name is set where Vergil can't see: still a warning, "likely" (M8 security review).
  assert.deepEqual(run(logs, guarded("env.isDevelopment")), [["app/api/user/set-password/route.ts", 3, "likely"]]);
  // NODE_ENV !== "production" is true on a host that never sets NODE_ENV (M8 code review).
  for (const cond of ["!env.isDevelopment", "env.isDevelopment || verbose", 'process.env.NODE_ENV === "production"', 'process.env.NODE_ENV !== "production"']) {
    assert.deepEqual(run(logs, guarded(cond)), [["app/api/user/set-password/route.ts", 3, "sure"]], cond);
  }
  const closed = { "server/auth.ts": lines("export function go(token) {", "  if (env.isDevelopment) {", "    setup();", "  }", "  console.log(token);", "}") };
  assert.deepEqual(run(logs, closed), [["server/auth.ts", 5, "sure"]], "the dev-only block has closed");
});

test("check 12: certificate checks off for mail or Redis named by their settings ask to confirm; an https.Agent stays sure", () => {
  const mail = lines("const t = {", "  secure: env.SMTP_SECURE,", "  ignoreTLS: env.SMTP_DISABLE_STARTTLS,", "  tls: env.SMTP_SECURE ? undefined : {", "    rejectUnauthorized: false,", "  },", "};");
  assert.deepEqual(run(safety, { "server/emails/mailer.ts": mail }), [["server/emails/mailer.ts", 5, "confirm"]]);
  const redis = lines("const options = {", '  tls: (env.REDIS_URL || "").startsWith("rediss://")', "    ? { rejectUnauthorized: false }", "    : undefined,", "};");
  assert.deepEqual(run(safety, { "server/storage/cache.ts": redis }), [["server/storage/cache.ts", 3, "confirm"]]);
  const agent = "export const agent = new https.Agent({ rejectUnauthorized: false });";
  assert.deepEqual(run(safety, { "server/pay.ts": agent }), [["server/pay.ts", 1, "sure"]]);
});
