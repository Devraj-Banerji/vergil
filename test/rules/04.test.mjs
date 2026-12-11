// Check 4: the database is open to everyone. Should-flag and should-not-flag examples.
import { test } from "node:test";
import assert from "node:assert/strict";
import rule from "../../plugins/vergil/scripts/rules/04-open-database.mjs";
import { project } from "../helpers/project.mjs";

const run = (files) => rule.run(project(files)).map((f) => [f.file, f.line, f.confidence]);
const M = "supabase/migrations/";

test("should flag: a Supabase table with no row-level security (sure, at its create line)", () => {
  const sql = "create table public.a (id int);\n\ncreate table b (id int);\nalter table public.a enable row level security;\n";
  assert.deepEqual(run({ [`${M}1_init.sql`]: sql }), [[`${M}1_init.sql`, 3, "sure"]]);
});

test("should flag: row-level security switched off in a later migration", () => {
  const files = {
    [`${M}1_init.sql`]: "create table public.notes (id int);\nalter table public.notes enable row level security;\n",
    [`${M}2_oops.sql`]: "-- quick fix\nalter table notes disable row level security;\n",
  };
  assert.deepEqual(run(files), [[`${M}2_oops.sql`, 2, "sure"]]);
});

test("should flag: a policy that lets anyone change or delete any row (likely)", () => {
  const sql = [
    "create table public.posts (id int);",
    "alter table public.posts enable row level security;",
    'create policy "edit" on public.posts for update using (true);',
    'create policy "anything"',
    "  on posts to anon",
    "  using ( true ) with check (true);",
  ].join("\n");
  assert.deepEqual(run({ [`${M}1.sql`]: sql }), [
    [`${M}1.sql`, 3, "likely"],
    [`${M}1.sql`, 4, "likely"],
  ]);
});

test("should not flag: tables with row-level security and sensible policies", () => {
  const sql = [
    "create table if not exists public.classes (id int);",
    "create table bookings (id int, user_id uuid);",
    "alter table public.classes enable row level security;",
    "alter table only public.bookings enable row level security;",
    'create policy "public timetable" on public.classes for select using (true);',
    'create policy "book" on public.bookings for insert with check (true);',
    'create policy "own" on public.bookings for delete to authenticated using (auth.uid() = user_id);',
    'create policy "admin" on public.bookings for all to service_role using (true);',
  ].join("\n");
  assert.deepEqual(run({ [`${M}1.sql`]: sql }), []);
});

test("should not flag: tables outside the public schema, dropped tables, commented-out SQL, other folders", () => {
  const files = {
    [`${M}1.sql`]: "create table private.audit (id int);\ncreate table tmp (id int);\ndrop table tmp;\n-- create table ghost (id int);\n/* create table ghost2 (id int); */\n",
    "prisma/migrations/1/migration.sql": "create table users (id int);\n",
  };
  assert.deepEqual(run(files), []);
});

test("should flag: Firebase test mode and rules open to everyone", () => {
  const rules = [
    "rules_version = '2';",
    "service cloud.firestore {",
    "  match /databases/{database}/documents {",
    "    match /{document=**} {",
    "      allow read, write: if request.time < timestamp.date(2026, 3, 1);",
    "    }",
    "    match /posts/{id} { allow write: if true; }",
    "    match /logs/{id} { allow create; }",
    "  }",
    "}",
  ].join("\n");
  assert.deepEqual(run({ "firestore.rules": rules }), [
    ["firestore.rules", 5, "sure"],
    ["firestore.rules", 7, "sure"],
    ["firestore.rules", 8, "sure"],
  ]);
  assert.deepEqual(run({ "database.rules.json": '{\n  "rules": {\n    ".read": true,\n    ".write": true\n  }\n}' }), [["database.rules.json", 4, "sure"]]);
});

test("should not flag: Firebase rules that check the user, or let everyone only read", () => {
  const rules = [
    "service cloud.firestore {",
    "  match /databases/{database}/documents {",
    "    match /notices/{id} {",
    "      allow read: if true;",
    "      allow create: if request.auth != null && request.resource.data.uid == request.auth.uid;",
    "      // allow write: if true;",
    "    }",
    "  }",
    "}",
  ].join("\n");
  assert.deepEqual(run({ "firestore.rules": rules, "storage.rules": "allow read;\nallow write: if request.auth != null;\n" }), []);
  assert.deepEqual(run({ "database.rules.json": '{ "rules": { ".read": true, ".write": "auth != null" } }' }), []);
});

// From the M1 task 3 code review.
test("should not flag: a repeated 'create table if not exists' keeps the security turned on earlier", () => {
  const files = {
    [`${M}1.sql`]: "create table if not exists public.a (id int);\nalter table public.a enable row level security;\n",
    [`${M}2.sql`]: "create table if not exists public.a (id int);\n",
  };
  assert.deepEqual(run(files), []);
});

test("renamed and dropped tables are followed", () => {
  const sql = "create table a (id int);\nalter table a rename to b;\nalter table b enable row level security;\ncreate table c (id int);\ncreate table d (id int);\ndrop table c, public.d cascade;\n";
  assert.deepEqual(run({ [`${M}1.sql`]: sql }), []);
});

test("should not flag: a restrictive policy (it only narrows access)", () => {
  const sql = "create table a (id int);\nalter table a enable row level security;\ncreate policy p on a as restrictive for update using (true);\n";
  assert.deepEqual(run({ [`${M}1.sql`]: sql }), []);
});

test("Firebase rules: a web address in a string doesn't hide the next rule, and ';' is optional", () => {
  const rules = "match /a/{id} {\n  allow create: if request.resource.data.url.matches('https://.*');\n  allow update: if true;\n}\nmatch /b/{id} {\n  allow read, write: if request.time < timestamp.date(2026, 3, 1)\n}\n";
  assert.deepEqual(run({ "firestore.rules": rules }), [
    ["firestore.rules", 3, "sure"],
    ["firestore.rules", 6, "sure"],
  ]);
});

test("should flag: the Realtime Database test-mode rule", () => {
  assert.deepEqual(run({ "database.rules.json": '{\n  "rules": {\n    ".read": "now < 1704067200000",\n    ".write": "now < 1704067200000"\n  }\n}' }), [["database.rules.json", 4, "sure"]]);
});

test("a big migration file is checked quickly", () => {
  const sql = Array.from({ length: 4000 }, (_, i) => `create table t${i} (id int);\nalter table t${i} enable row level security;`).join("\n");
  const start = performance.now();
  assert.deepEqual(run({ [`${M}big.sql`]: sql }), []);
  assert.ok(performance.now() - start < 500, "under half a second");
});
