// Check 3: a secret key reaches visitors' browsers. Should-flag and should-not-flag examples.
import { test } from "node:test";
import assert from "node:assert/strict";
import rule from "../../plugins/vergil/scripts/rules/03-secret-in-browser.mjs";
import { serverOnlyName, parseEnvLine, envLineSecret } from "../../plugins/vergil/scripts/lib/env.mjs";
import { FAKES, rand } from "../helpers/sample.mjs";
import { project } from "../helpers/project.mjs";

const run = (files) => rule.run(project(files)).map((f) => [f.file, f.line, f.confidence]);

const SHOULD_FLAG_ENV = {
  "Stripe secret key behind VITE_": [`VITE_STRIPE_SECRET_KEY=${FAKES.stripe_test()}`, "sure"],
  "OpenAI key behind NEXT_PUBLIC_": [`NEXT_PUBLIC_OPENAI_API_KEY=${FAKES.openai()}`, "sure"],
  "Supabase service role key behind NEXT_PUBLIC_": [`NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY=${FAKES.supabase_service()}`, "sure"],
  "Gemini key behind VITE_ (a Google key, named as a server one)": [`VITE_GEMINI_API_KEY=${FAKES.gemini()}`, "likely"],
  "a password behind REACT_APP_": [`REACT_APP_ADMIN_PASSWORD=${rand("pw", 14)}`, "likely"],
  "a database address with a password behind EXPO_PUBLIC_": ["EXPO_PUBLIC_DATABASE_URL=postgres://app:Xk29LmQ7pZr4@db.example.com/app", "sure"],
  "a quoted value with export": [`export VITE_RESEND_API_KEY="${rand("re", 30)}"`, "likely"],
};

for (const [name, [line, confidence]] of Object.entries(SHOULD_FLAG_ENV)) {
  test(`should flag: ${name}`, () => {
    assert.deepEqual(run({ ".env.local": `# settings\n${line}\n` }), [[".env.local", 2, confidence]]);
  });
}

const SHOULD_NOT_FLAG_ENV = {
  "Supabase anon key behind NEXT_PUBLIC_": `NEXT_PUBLIC_SUPABASE_ANON_KEY=${FAKES.supabase_anon()}`,
  "Supabase anon key under a 'publishable' name": `VITE_SUPABASE_PUBLISHABLE_KEY=${FAKES.supabase_anon()}`,
  "Stripe publishable key": `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=${FAKES.stripe_publishable()}`,
  "Firebase web key": `VITE_FIREBASE_API_KEY=${FAKES.firebase_web()}`,
  "a public web address": "NEXT_PUBLIC_SUPABASE_URL=https://abc.supabase.co",
  "a site name": "VITE_APP_NAME=Riverside Runners",
  "a password rule, not a password": "NEXT_PUBLIC_PASSWORD_MIN_LENGTH=10",
  "an AI model name": "VITE_OPENAI_MODEL=gpt-4o-mini",
  "a map token meant for browsers": `VITE_MAPBOX_TOKEN=pk.${rand("mapbox", 40)}`,
  "a placeholder": "VITE_OPENAI_API_KEY=your-openai-key-here",
  "an empty value": "NEXT_PUBLIC_STRIPE_SECRET_KEY=",
  "a server secret without a browser prefix": `STRIPE_SECRET_KEY=${FAKES.stripe_live()}`,
  "a server AI key without a browser prefix": `ANTHROPIC_API_KEY=${FAKES.anthropic()}`,
};

for (const [name, line] of Object.entries(SHOULD_NOT_FLAG_ENV)) {
  test(`should not flag: ${name}`, () => {
    assert.deepEqual(run({ ".env": `${line}\n` }), []);
  });
}

test("should not flag: a browser-prefixed secret in an example file (placeholders belong there)", () => {
  assert.deepEqual(run({ ".env.example": "VITE_STRIPE_SECRET_KEY=sk_test_...\n" }), []);
});

test("should flag: code that reads a secret setting with a browser prefix, when no .env shows it", () => {
  const files = {
    "src/lib/ai.ts": "// AI helper\nconst key = import.meta.env.VITE_OPENAI_API_KEY;\nconst again = import.meta.env.VITE_OPENAI_API_KEY;\n",
    "app/page.tsx": '"use client";\nconst k = process.env["NEXT_PUBLIC_STRIPE_SECRET_KEY"];\n',
  };
  assert.deepEqual(run(files), [
    ["src/lib/ai.ts", 2, "likely"],
    ["app/page.tsx", 2, "likely"],
  ]);
});

test("should not flag the code twice: the .env line is the finding when the .env holds the setting", () => {
  const files = { ".env": `VITE_STRIPE_SECRET_KEY=${FAKES.stripe_test()}\n`, "src/pay.ts": "const k = import.meta.env.VITE_STRIPE_SECRET_KEY;\n" };
  assert.deepEqual(run(files), [[".env", 1, "sure"]]);
});

test("should not flag: code that reads a public setting, or a server setting on the server", () => {
  const files = {
    "src/supabase.ts": "createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY);\n",
    "lib/stripe.ts": "new Stripe(process.env.STRIPE_SECRET_KEY);\n",
    "src/key.ts": "const k = import.meta.env.VITE_SUPABASE_SERVICE_ROLE_KEY;\n",
    ".env": `VITE_SUPABASE_SERVICE_ROLE_KEY=${FAKES.supabase_anon()}\n`, // checked: it holds the public anon key
  };
  assert.deepEqual(run(files), []);
});

test("should flag: Vite settings that copy every setting into the browser code", () => {
  const files = {
    "vite.config.ts": 'export default defineConfig({\n  define: { "process.env": process.env },\n});\n',
    "web/vite.config.js": "const env = loadEnv(mode, process.cwd(), '');\nexport default { define: { 'process.env': JSON.stringify(env) } };\n",
  };
  assert.deepEqual(run(files), [
    ["vite.config.ts", 2, "sure"],
    ["web/vite.config.js", 2, "sure"],
  ]);
});

test("should not flag: Vite settings that copy only the VITE_ settings, or one fixed value", () => {
  const files = {
    "vite.config.ts": "const env = loadEnv(mode, process.cwd());\nexport default { define: { 'process.env': env } };\n",
    "vite.config.mjs": 'export default { define: { "process.env.NODE_ENV": JSON.stringify(mode), "process.env": {} } };\n',
  };
  assert.deepEqual(run(files), []);
});

test("should flag: a server secret copied into the browser code by next.config", () => {
  const text = "module.exports = {\n  env: {\n    SITE_NAME: 'Craft shop',\n    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,\n  },\n};\n";
  assert.deepEqual(run({ "next.config.js": text }), [["next.config.js", 4, "sure"]]);
});

test("should not flag: next.config that copies only public values", () => {
  const text = "export default {\n  env: { SITE_NAME: 'Craft shop', NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.ANON },\n  images: { remotePatterns: [] },\n};\n";
  assert.deepEqual(run({ "next.config.mjs": text }), []);
});

test("server-only setting names", () => {
  for (const n of ["STRIPE_SECRET_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "SUPABASE_SERVICE_ROLE_KEY", "DATABASE_URL", "JWT_SECRET", "ADMIN_PASSWORD", "TWILIO_AUTH_TOKEN", "HF_TOKEN", "CLERK_SECRET_KEY", "AWS_SECRET_ACCESS_KEY"]) {
    assert.ok(serverOnlyName(n), n);
  }
  for (const n of ["SUPABASE_ANON_KEY", "STRIPE_PUBLISHABLE_KEY", "FIREBASE_API_KEY", "GOOGLE_MAPS_API_KEY", "MAPBOX_TOKEN", "PASSWORD_MIN_LENGTH", "OPENAI_MODEL", "SUPABASE_URL", "RECAPTCHA_SITE_KEY", "GITHUB_CLIENT_ID", "POSTHOG_KEY"]) {
    assert.ok(!serverOnlyName(n), n);
  }
});

test("reading .env lines", () => {
  assert.deepEqual(parseEnvLine("A=1"), { name: "A", value: "1" });
  assert.deepEqual(parseEnvLine('export B="two words" # note'), { name: "B", value: "two words" });
  assert.deepEqual(parseEnvLine("C=x # note"), { name: "C", value: "x" });
  assert.equal(parseEnvLine("# A=1"), null);
  assert.equal(parseEnvLine(""), null);
});

test("a .env secret is never shown in full", () => {
  const key = FAKES.stripe_test();
  const hit = envLineSecret(`VITE_STRIPE_SECRET_KEY=${key}`, ".env");
  assert.ok(!hit.evidence.includes(key));
  const out = rule.run(project({ ".env": `VITE_STRIPE_SECRET_KEY=${key}\n` }));
  assert.ok(!JSON.stringify(out).includes(key));
});

// From the M1 task 2 code review.
test("should not flag: a secret named only in a choice inside next.config's env (it's the value, not a key)", () => {
  const text = "module.exports = {\n  env: { API_BASE: isProd ? process.env.PROD_SECRET : 'x' },\n};\n";
  assert.deepEqual(run({ "next.config.js": text }), []);
});

test("should not flag: a public web address with a path, under a database-like name", () => {
  assert.deepEqual(run({ ".env": "NEXT_PUBLIC_DATABASE_URL=https://api.example.com/v1\n" }), []);
});

test("should not flag: test files that read a browser-prefixed secret (tests don't run in visitors' browsers)", () => {
  const code = "const key = import.meta.env.VITE_OPENAI_API_KEY;\n";
  assert.deepEqual(run({ "test/ai.test.ts": code, "src/ai.spec.ts": code }), []);
  assert.deepEqual(run({ "src/ai.ts": code }).length, 1, "the same line in app code is flagged");
});
