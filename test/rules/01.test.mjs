// Check 1: a secret key is written in the code. Should-flag and should-not-flag examples.
// Key-shaped values are assembled at runtime, so this file holds none (as in the old repo's redact tests).
import { test } from "node:test";
import assert from "node:assert/strict";
import rule, { secretOnLine } from "../../plugins/vergil/scripts/rules/01-secret-in-code.mjs";
import { maskSecrets } from "../../plugins/vergil/scripts/lib/secrets.mjs";
import { rand, FAKES } from "../helpers/sample.mjs";
import { project, fakeGit } from "../helpers/project.mjs";

const r = (n, seed = "t") => rand(seed, n);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (payload) => `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}.${r(43, "sig")}`;

const SHOULD_FLAG = {
  "Stripe secret key": [`const stripe = new Stripe("${"sk" + "_live_" + r(32)}");`, "sure"],
  "Stripe test key": [`stripe("${"sk" + "_test_" + r(24)}")`, "sure"],
  "Stripe restricted key": [`key: "${"rk" + "_live_" + r(24)}"`, "sure"],
  "OpenAI key": [`const openai = new OpenAI({ apiKey: "${"sk" + "-proj-" + r(40)}" });`, "sure"],
  "Anthropic key": [`new Anthropic({ apiKey: "${"sk" + "-ant-api03-" + r(40)}" })`, "sure"],
  "AWS access key": [`aws_access_key_id = ${"AK" + "IA" + "Z".repeat(16)}`, "sure"],
  "GitHub classic token": [`const t = "${"gh" + "p_" + r(36)}";`, "sure"],
  "GitHub fine-grained token": [`token: ${"github" + "_pat_" + r(30)}`, "sure"],
  "Slack token": [`SLACK = "${"xo" + "xb-" + r(24)}"`, "sure"],
  "npm token": [`//registry.npmjs.org/:_authToken=${"np" + "m_" + r(36)}`, "sure"],
  "Supabase service role key": [`const key = "${jwt({ role: "service_role", iss: "supabase" })}";`, "sure"],
  "a token of unknown kind": [`Authorization: Bearer ${jwt({ sub: "123", name: "test" })}`, "likely"],
  "Google key outside Firebase": [`const gemini = "${"AI" + "za" + r(35)}";`, "likely"],
  "database password in a web address": ["DATABASE_URL=postgres://admin:hunter2pass@db.example.com:5432/app", "sure"],
  "private key block": ["-----BEGIN RSA PRIVATE KEY-----", "sure"],
  "hard-coded password": ['const password = "correct-horse-battery";', "likely"],
  "password compared with a fixed value": ['if (form.password === "salon2024!") setAdmin(true);', "likely"],
  "camelCase secret": [`const dbPassword = "${r(16)}";`, "likely"],
  "JSON secret": [`"client_secret": "${r(24)}"`, "likely"],
  // From the M1 task 1 code review: real secrets that were missed.
  "a weak secret that contains a secret word": ['const JWT_SECRET = "supersecretkey123";', "likely"],
  "an admin password that contains a secret word": ['const ADMIN_PASSWORD = "MyPassword2024!";', "likely"],
  "a password that starts like a default word": ['const password = "admin2024!";', "likely"],
  "a database password that starts with dev": ["DATABASE_URL=postgres://app:devOps9Prod@db.prod.example.com/app", "sure"],
  "a secret next to a public key on one line": [`const s = { publishableKey: "${"pk" + "_live_" + r(24)}", secretKey: "${r(16)}" };`, "likely"],
  "Stripe webhook secret": [`constructEvent(body, sig, "${"wh" + "sec_" + r(32)}")`, "sure"],
  "Supabase new-style secret key": [`createClient(url, "${"sb" + "_secret_" + r(32)}")`, "sure"],
  "an old-style OpenAI key": [`const key = "${"sk" + "-" + r(48)}";`, "sure"],
};

const SHOULD_FLAG_CONFIG = {
  "YAML bare value": ["config.yml", `  password: ${r(14)}`],
  "ini bare value": [".npmrc", `password=${r(12)}`],
  "real key pasted into an example file": [".env.example", `STRIPE_SECRET=${r(20)}`],
};

for (const [name, [line, confidence]] of Object.entries(SHOULD_FLAG)) {
  test(`should flag: ${name}`, () => {
    const hit = secretOnLine(line, { path: "src/app.ts" });
    assert.ok(hit, `not flagged: ${line}`);
    assert.equal(hit.confidence, confidence);
  });
}

for (const [name, [path, line]] of Object.entries(SHOULD_FLAG_CONFIG)) {
  test(`should flag: ${name}`, () => {
    assert.ok(secretOnLine(line, { path }), `not flagged: ${line}`);
  });
}

const SHOULD_NOT_FLAG = {
  "Supabase anon key (public by design)": `const SUPABASE_KEY = "${jwt({ role: "anon", iss: "supabase" })}";`,
  "Stripe publishable key (public by design)": `const stripePk = "${"pk" + "_live_" + r(32)}";`,
  "key read from env": "const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);",
  "key read from Vite env": "const key = import.meta.env.VITE_SUPABASE_ANON_KEY;",
  "placeholder: your key here": "STRIPE_SECRET_KEY=sk_live_your_key_here",
  "placeholder: x's": 'const apiKey = "xxxxxxxxxxxxxxxxxxxx";',
  "placeholder: angle brackets": 'apiKey: "<your-openai-key>"',
  "placeholder: changeme": 'password: "changeme123"',
  "local database": 'connectionString: "postgres://postgres:postgres@localhost:5432/recipes"',
  "Docker service name": "DATABASE_URL=postgres://app:devpass123@db:5432/app",
  "web address built from settings": "const url = `postgres://${user}:${process.env.DB_PASS}@db.example.com/app`;",
  "a label": 'passwordLabel: "Password"',
  "a sentence": 'const passwordTooShort = "Use at least 10 characters";',
  "a cookie name": 'export const SESSION_COOKIE_NAME = "app-session-token";',
  "a value that names a token": 'export const tokenStorageKey = "sb-auth-token";',
  "the name of a setting": 'export const secretEnvName = "STRIPE_WEBHOOK_SECRET";',
  "a translation key": 'const passwordText = t("auth.password.label");',
  "a path": 'export const passwordResetPath = "/account/reset-password";',
  "a CSS class that starts with sk-": 'className="sk-loading-spinner-container-large"',
  "a CSS class that starts with sk- and has a digit": 'className="sk-three-bounce-child-123"',
  "Supabase publishable key (public by design)": `createClient(url, "${"sb" + "_publishable_" + r(32)}")`,
  "a default word with digits": 'password: "changeme123"',
  "a type check": 'if (typeof password === "string") check(password);',
  "a form field": "const passwordField = form.password;",
  "an empty value": 'const [password, setPassword] = useState("");',
  "an input placeholder": '<input type="password" placeholder="Your password" />',
  "a URL with the user's id": "return fetch(`https://api.example.com/users/${user.id}`);",
  "a template value": 'apiKey: "${OPENAI_API_KEY}"',
  "a regex for passwords": 'const passwordPattern = "^(?=.*[0-9]).{10,}$";',
  // Found when the checker ran on this repo (M1 task 2).
  "a regular expression's text named like a secret": 'const SECRET_WORD = "(?:password|passwd|pwd|secret|token)";',
  "a web address built from a token setting": "git clone https://${token}:x-oauth-basic@git.example.com/repo.git",
};

for (const [name, line] of Object.entries(SHOULD_NOT_FLAG)) {
  test(`should not flag: ${name}`, () => {
    assert.equal(secretOnLine(line, { path: "src/app.ts" }), null, line);
  });
}

test("should not flag: the Firebase web apiKey inside a Firebase config", () => {
  const project = {
    files: [
      {
        path: "src/firebase.ts",
        lines: ["const firebaseConfig = {", `  apiKey: "${FAKES.firebase_web()}",`, '  authDomain: "club.firebaseapp.com",', "};"],
      },
    ],
  };
  assert.deepEqual(rule.run(project), []);
});

test("should flag: a Google key in Firebase server code (no web config near it)", () => {
  const lines = ['import { initializeApp } from "firebase-admin/app";', "initializeApp();", "", `const gemini = "${FAKES.firebase_web()}";`];
  const out = rule.run({ files: [{ path: "functions/index.ts", lines }] });
  assert.deepEqual(out.map((f) => [f.line, f.confidence]), [[4, "likely"]]);
});

test("a password with @ in it is masked whole (security review, M1 task 1)", () => {
  for (const [line, password] of [
    ["postgres://admin:p@ssw0rdVerySecret99@db.example.com:5432/app", "p@ssw0rdVerySecret99"],
    ["mongodb+srv://admin:a@Xk29LmQ7pZr4@cluster0.abc12.mongodb.net/shop", "a@Xk29LmQ7pZr4"],
  ]) {
    const hit = secretOnLine(line, { path: "server/db.js" });
    assert.ok(hit, line);
    for (let i = 0; i + 6 <= password.length; i++) {
      assert.ok(!hit.evidence.includes(password.slice(i, i + 6)), `evidence shows part of the password: ${hit.evidence}`);
    }
    assert.match(hit.evidence, /@(db\.example\.com|cluster0\.abc12\.mongodb\.net)$/);
  }
});

test("a token used as the user name in a web address is masked too", () => {
  const token = r(24, "url-token");
  const hit = secretOnLine(`git clone https://${token}:x-oauth-basic@git.example.com/repo.git`, { path: "a.sh" });
  assert.ok(hit);
  assert.ok(!hit.evidence.includes(token), hit.evidence);
});

test("should not flag: bare values in code files (only settings files use that form)", () => {
  assert.equal(secretOnLine(`password=${r(12)}`, { path: "src/app.ts" }), null);
});

test("should not flag: keys in .env files (they belong there; check 2 covers them)", () => {
  const key = FAKES.stripe_live();
  const project = {
    files: [
      { path: ".env", text: "", lines: [`STRIPE_SECRET_KEY=${key}`] },
      { path: "app/.env.production", text: "", lines: [`STRIPE_SECRET_KEY=${key}`] },
      { path: "lib/stripe.ts", text: "", lines: [`new Stripe("${key}")`] },
    ],
  };
  const out = rule.run(project);
  assert.deepEqual(out.map((f) => [f.file, f.line]), [["lib/stripe.ts", 1]]);
});

test("a finding never shows the whole key", () => {
  for (const name of Object.keys(FAKES)) {
    const key = FAKES[name]();
    const hit = secretOnLine(`const k = "${key}";`, { path: "src/app.ts" });
    if (!hit) continue;
    assert.ok(!hit.evidence.includes(key), `${name}: evidence shows the key`);
    assert.ok(hit.evidence.endsWith("…") && hit.evidence.length <= 9, `${name}: evidence shows too much: ${hit.evidence}`);
  }
});

test("one finding per line, with its line number", () => {
  const key = FAKES.stripe_live();
  const project = { files: [{ path: "a.ts", text: "", lines: ["// ok", `const a = "${key}", b = "${key}";`] }] };
  const out = rule.run(project);
  assert.equal(out.length, 1);
  assert.equal(out[0].line, 2);
  assert.equal(out[0].check, 1);
});

// Keys in old commits (decision 7).
const OLD = FAKES.stripe_live_old();
const NOW = FAKES.stripe_live();

test("should flag: a key deleted from the code but still in an old commit, with its commit", () => {
  const git = fakeGit({
    commits: [
      { id: "1a2b3c4", files: { "scripts/seed.ts": `import Stripe from "stripe";
const s = new Stripe("${OLD}");` } },
      { id: "5d6e7f8", files: { "lib/stripe.ts": "new Stripe(process.env.STRIPE_SECRET_KEY);" } },
    ],
  });
  const out = rule.run(project({ "lib/stripe.ts": "new Stripe(process.env.STRIPE_SECRET_KEY);" }, git));
  assert.deepEqual(out.map((f) => [f.file, f.line, f.commit, f.confidence]), [["scripts/seed.ts", 2, "1a2b3c4", "sure"]]);
  assert.ok(!JSON.stringify(out).includes(OLD), "the key itself is never in a finding");
});

test("should flag: a key moved from the code into .env is still in the old commit", () => {
  const git = fakeGit({ commits: [{ id: "1a2b3c4", files: { "lib/stripe.ts": `new Stripe("${NOW}");` } }] });
  const out = rule.run(project({ "lib/stripe.ts": "new Stripe(process.env.STRIPE_SECRET_KEY);", ".env.local": `STRIPE_SECRET_KEY=${NOW}` }, git));
  assert.deepEqual(out.map((f) => [f.file, f.commit]), [["lib/stripe.ts", "1a2b3c4"]]);
});

test("should not flag twice: a key still in the code is reported once, as it is now", () => {
  const git = fakeGit({ commits: [{ id: "1a2b3c4", files: { "lib/stripe.ts": `new Stripe("${NOW}");` } }] });
  const out = rule.run(project({ "lib/stripe.ts": `new Stripe("${NOW}");` }, git));
  assert.deepEqual(out.map((f) => [f.file, f.commit ?? null]), [["lib/stripe.ts", null]]);
});

test("one finding per old key, at the oldest commit that added it", () => {
  const git = fakeGit({
    commits: [
      { id: "aaaaaaa", files: { "a.ts": `k("${OLD}")` } },
      { id: "bbbbbbb", files: { "b.ts": `k("${OLD}")` } },
    ],
  });
  assert.deepEqual(rule.run(project({}, git)).map((f) => [f.file, f.commit]), [["a.ts", "aaaaaaa"]]);
});

test("should not flag: an old commit's .env (check 2 covers it), its placeholders, or its public keys", () => {
  const git = fakeGit({
    commits: [
      {
        id: "1a2b3c4",
        files: {
          ".env": `STRIPE_SECRET_KEY=${OLD}`,
          "a.ts": 'const key = "your-key-here";',
          "b.ts": `const anon = "${FAKES.supabase_anon()}";`,
          "firebase.ts": `const c = {
  apiKey: "${FAKES.firebase_web()}",
  authDomain: "x.firebaseapp.com",
};`,
        },
      },
    ],
  });
  assert.deepEqual(rule.run(project({}, git)), []);
});

// From the M1 task 2 code review.
const pem = (body) => `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`;

test("should flag: a deleted private key, even when another private key is in the code now", () => {
  const git = fakeGit({ commits: [{ id: "1a2b3c4", files: { "old-admin.pem": pem("MIIEvQIBADANBgkqhkiG9w0BAQEFAAOLDKEYAAAA") } }] });
  const out = rule.run(project({ "dev.pem": pem("MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkBBBB") }, git));
  assert.deepEqual(out.map((f) => [f.file, f.commit ?? null]), [["dev.pem", null], ["old-admin.pem", "1a2b3c4"]]);
});

test("should flag: an old private key replaced by a new one in the same file (both start with the same line)", () => {
  const git = fakeGit({ commits: [{ id: "1a2b3c4", files: { "lib/sa.ts": pem("MIIEvQIBADANBgkqhkiG9w0BAQEFAAOLDKEYAAAA") } }] });
  const out = rule.run(project({ "lib/sa.ts": pem("MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkBBBB") }, git));
  assert.deepEqual(out.map((f) => [f.file, f.commit ?? null]), [["lib/sa.ts", null], ["lib/sa.ts", "1a2b3c4"]]);
  // The twin: the same key, still there unchanged, is reported once, in the code as it is now.
  const same = pem("MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkBBBB");
  const out2 = rule.run(project({ "lib/sa.ts": same }, fakeGit({ commits: [{ id: "1a2b3c4", files: { "lib/sa.ts": same } }] })));
  assert.deepEqual(out2.map((f) => [f.file, f.commit ?? null]), [["lib/sa.ts", null]]);
});

test("should flag: an old key on a line that is still in the file is found once, in the code now", () => {
  const now = `const s = new Stripe("${NOW}");\n`;
  const git = fakeGit({ commits: [{ id: "1a2b3c4", files: { "lib/stripe.ts": now } }] });
  assert.deepEqual(rule.run(project({ "lib/stripe.ts": now }, git)).map((f) => [f.file, f.commit ?? null]), [["lib/stripe.ts", null]]);
});

test("should not flag: a Firebase web key changed in a later commit (the file is still a Firebase config)", () => {
  const now = `const firebaseConfig = {\n  apiKey: "${FAKES.firebase_web()}",\n  projectId: "club",\n  storageBucket: "club.appspot.com",\n  messagingSenderId: "804512339027",\n  appId: "1:8:web:5f",\n  authDomain: "club.firebaseapp.com",\n};`;
  // The later commit's change shows only the apiKey line and its near neighbours, none of them Firebase words.
  const git = fakeGit({ commits: [{ id: "1a2b3c4", files: { "src/firebase.ts": `const firebaseConfig = {\n  apiKey: "${FAKES.gemini()}",\n  projectId: "club",` } }] });
  assert.deepEqual(rule.run(project({ "src/firebase.ts": now }, git)), []);
});

test("should not flag as old: a key in a file that's still there but too big to read now", () => {
  const git = fakeGit({ commits: [{ id: "1a2b3c4", files: { "data/seed.json": `{"key": "${NOW}"}` } }] });
  assert.deepEqual(rule.run(project({}, git, ["data/seed.json"])), []);
});

test("check 1, should not flag: 'change me' and 'generate' placeholders in an example file (fourth safety-net round, 2026-11-18)", () => {
  for (const line of [
    "CLASS_WEBHOOK_SECRET=change-me-to-a-long-random-string",
    "WEBHOOK_SECRET=changeme_to_something_long",
    "SESSION_SECRET=generate-a-long-random-string",
    "JWT_SECRET=random-string-of-64-characters",
    "API_SECRET=set-me-before-deploying",
  ]) {
    assert.equal(secretOnLine(line, { path: ".env.example" }), null, line);
  }
});

test("check 1, should flag: a real-looking secret next to the new placeholder words", () => {
  for (const line of [`WEBHOOK_SECRET=${r(40, "wh")}`, `SESSION_SECRET=${r(32, "ses")}changeme`]) {
    assert.ok(secretOnLine(line, { path: ".env.local" }), line);
  }
});

test("check 1, should flag: real passwords that start with the new placeholder words (code review, 2026-11-18)", () => {
  for (const line of [
    "DB_PASSWORD=Random_Horse_42!",
    `SESSION_SECRET=random_${r(32, "rs")}`,
    `API_SECRET=generate-${r(32, "gs")}`,
  ]) {
    assert.ok(secretOnLine(line, { path: ".env.local" }), line);
  }
});

test("check 1 (M7 review): a long key across the 4,000-character cut of a minified line is found; none, nothing", () => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const key = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ role: "service_role", iss: "supabase", pad: "x".repeat(120) })}.${r(43, "sig")}`;
  assert.ok(key.length > 200);
  const before = "a=1;".repeat(997) + "xx"; // the key starts at character 3990
  const text = `${before}const k="${key}";${"b=2;".repeat(2000)}`;
  const file = { path: "dist2/app.js", text, lines: [text.slice(0, 4000)], long: [[0, text]] };
  const found = rule.run({ files: [file], paths: [file.path], git: fakeGit() });
  assert.equal(found.length, 1);
  assert.equal(found[0].line, 1);
  const clean = { path: "dist2/app.js", text: "a=1;".repeat(3000), lines: ["a=1;".repeat(1000)], long: [[0, "a=1;".repeat(3000)]] };
  assert.deepEqual(rule.run({ files: [clean], paths: [clean.path], git: fakeGit() }), []);
});

test("check 1 (M7 tuning), should not flag: translations, option values, AI token settings, placeholders, made-up keys in tests", () => {
  const files = {
    "shared/i18n/locales/ja_JP/translation.json": '{ "Client Secret": "クライアントシークレット", "API Secret": "API-Passwort" }',
    "app/stores/AuthStore.ts": 'const res = await fetch(url, { credentials: "same-origin" });',
    "worker/src/constants/prices.json": '{ "tokenizerModel": "gpt-4o-2024-05-13" }',
    ".env.sample": "AWS_ACCESS_KEY_ID=get_a_key_from_aws",
    "web/src/__tests__/llm.servertest.ts": 'const created = { secretKey: "sk-updated-9f3k2" };',
    "packages/api/src/cdn/__tests__/cookies.test.ts": "const privateKey = '-----BEGIN RSA PRIVATE KEY-----\ntest\n-----END RSA PRIVATE KEY-----';",
    "packages/api/src/filter.spec.ts": "const input = 'dispatch this with sk-proj-FAKE1234567890ABCDEFGHIJ';",
    ".env.example": '# KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----"',
  };
  assert.deepEqual(rule.run(project(files)).map((f) => [f.file, f.confidence]), []);
});

test("check 1 (M7 tuning), should flag: a provider key in a test asks to confirm; real ones elsewhere stay sure or likely", () => {
  const key = "sk" + "_live_" + r(32, "m7t");
  const body = "MIIEv" + r(120, "pem");
  const files = {
    "src/__tests__/pay.test.ts": `const stripe = new Stripe("${key}");`,
    "src/__tests__/test-mode.test.ts": `const stripe = new Stripe("${"sk" + "_test_" + r(32, "m7tt")}");`,
    "src/pay.ts": `const stripe = new Stripe("${key}");`,
    "src/db.ts": `const dbPassword = "${r(18, "pw")}";`,
    "src/key.ts": `const pem = "-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----";`,
  };
  assert.deepEqual(
    rule.run(project(files)).map((f) => [f.file, f.confidence]),
    // A live key leaks from a test file just the same, so it stays "sure" there (M7 code review).
    [["src/__tests__/pay.test.ts", "sure"], ["src/__tests__/test-mode.test.ts", "confirm"], ["src/pay.ts", "sure"], ["src/db.ts", "likely"], ["src/key.ts", "sure"]],
  );
});

test("check 1 (M7 tuning): a one-line private key with a stand-in body isn't a key; one with a real body is", () => {
  const BS = String.fromCharCode(92);
  const one = (body) => `const k = '-----BEGIN PRIVATE KEY-----${BS}n${body}${BS}n-----END PRIVATE KEY-----';`;
  assert.equal(secretOnLine(one("test-key"), { path: "src/k.ts" }), null);
  assert.equal(secretOnLine(one("..."), { path: "src/k.ts" }), null);
  assert.equal(secretOnLine(one("MIIEv" + r(200, "pem1")), { path: "src/k.ts" })?.what, "private key");
});

test("check 1 (M7 tuning), both ways: names and versions aren't secrets; random values and passphrases still are", () => {
  const not = [
    "tokenConfig = 'tokenConfig',",
    "refreshToken = 'refreshToken',",
    "max_context_tokens: 'maxContextTokens',",
    '"@aws-sdk/credential-providers": "^3.1045.0",',
    "requested_token_use: 'on_behalf_of',",
  ];
  for (const line of not) assert.equal(secretOnLine(line, { path: "src/a.ts" }), null, line);
  const yes = [
    `const API_TOKEN = "${r(24, "tok")}";`,
    'const password = "correct-horse-battery";',
    'const JWT_SECRET = "supersecretkey123";',
  ];
  for (const line of yes) assert.equal(secretOnLine(line, { path: "src/a.ts" })?.confidence, "likely", line);
  assert.deepEqual(rule.run(project({ ".github/scripts/test-channel-compose.mjs": `const SLACK_SIGNING_SECRET = "${r(24, "sl")}";` })), [], "a test script: guesses are left out");
});

test("check 1 (M7 code review of the tuning fixes): weak secrets chosen by hand are still flagged, and masked", () => {
  const weak = [
    'const JWT_SECRET = "bakerySessionSecretKey";',
    'const SESSION_SECRET = "keyboardcatbakery";',
    'const apiToken = "AbCdEfGhIjKlMnOpQrSt";',
    'const DB_PASSWORD = "Contraseña2024!";',
    'const apiSecret = "1.5Hk29fLqz7Pw0Xs3Vb8";',
  ];
  for (const line of weak) {
    assert.equal(secretOnLine(line, { path: "src/a.ts" })?.confidence, "likely", line);
    const value = /"([^"]+)"/.exec(line)[1];
    assert.ok(!maskSecrets(line).includes(value), `masked: ${line}`);
  }
});

test("check 1 (M7 code review): stand-in keys stay out of the history too; encrypted keys and translation-named credentials count", () => {
  const git = fakeGit({ commits: [{ id: "abc1234", files: { "src/__tests__/k.test.ts": "-----BEGIN RSA PRIVATE KEY-----\ntest\n-----END RSA PRIVATE KEY-----" } }] });
  assert.deepEqual(rule.run({ files: [], paths: [], git }), [], "a stand-in in an old commit");
  const enc = project({ "certs/server.key.ts": "export const k = `-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,9F3A\n\n" + r(64, "e1") + "\n-----END RSA PRIVATE KEY-----`;" });
  assert.deepEqual(rule.run(enc).map((f) => f.what), ["private key"], "an encrypted key");
  const gcp = project({ "config/translation-service-account.json": `{ "private_key": "-----BEGIN PRIVATE KEY-----\n${r(200, "g1")}\n-----END PRIVATE KEY-----\n" }` });
  assert.deepEqual(rule.run(gcp).map((f) => f.what), ["private key"], "a translation service's credentials aren't a translation file");
});

test("check 1 (M7 security review), both ways: web-address passwords to example hosts in tests; key headers with text after", () => {
  const pw = "S3cr3tPr0dPassw0rd9";
  assert.deepEqual(rule.run(project({ "packages/api/src/utils/axios.spec.ts": "process.env.proxy = 'http://user:pass@proxy.example.com:3128';" })), [], "a reserved example host in a test");
  assert.deepEqual(rule.run(project({ "scripts/test-connection.ts": `const url = "postgres://admin:${pw}@db.shop-prod.io/app";` })).map((f) => f.confidence), ["sure"], "a real host and a random-looking password, in a test");
  assert.deepEqual(rule.run(project({ "src/db.ts": `const url = "postgres://admin:${pw}@db.example.com/app";` })).map((f) => f.confidence), ["sure"], "outside tests, unchanged");
  assert.equal(secretOnLine("const K = '-----BEGIN PRIVATE KEY-----vertex-test-key';", { path: "src/a.ts" }), null, "text after the header");
  const body = "MIIEv" + r(64, "pemb");
  assert.equal(secretOnLine("-----BEGIN PRIVATE KEY-----", { path: "src/a.ts", next: body })?.what, "private key", "a run of base64 next");
  assert.equal(secretOnLine("-----BEGIN PRIVATE KEY-----", { path: "src/a.ts", next: "mockEnv.AWS_CLOUDFRONT_KEY_PAIR_ID = 'APKAEXAMPLE';" }), null, "code next");
});

// M9: Vergil's own report quoted a key's header in a sentence, and the words after it, run together, read as a body.
test("check 1 (M9), both ways: a key header quoted in prose isn't a key; a header joined to a real body still is", () => {
  const BS = String.fromCharCode(92);
  const prose = [
    "    `-----BEGIN PRIVATE KEY-----` header and 3 more), and two print yes or no for \"does the key contain BEGIN/END\".",
    "It logs the \"-----BEGIN RSA PRIVATE KEY-----\" line followed by three more characters of the key, nothing else at all.",
  ];
  for (const line of prose) assert.equal(secretOnLine(line, { path: "docs/report.md" }), null, line.slice(0, 40));
  const body = "MIIEv" + r(120, "m9pem");
  const joined = [
    `const k = "-----BEGIN PRIVATE KEY-----${BS}n" + "${body}";`,
    `const k = '-----BEGIN PRIVATE KEY-----' + '${body}';`,
    `KEY="-----BEGIN RSA PRIVATE KEY----- ${body.slice(0, 64)} ${body.slice(64)} -----END RSA PRIVATE KEY-----"`,
    `const k = \`-----BEGIN PRIVATE KEY-----${BS}n${body}${BS}n\`;`,
  ];
  for (const line of joined) assert.equal(secretOnLine(line, { path: "src/k.ts" })?.what, "private key", line.slice(0, 50));
});
