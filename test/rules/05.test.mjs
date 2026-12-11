// Check 5: server code changes data without a sign-in check. Should-flag and should-not-flag examples.
import { test } from "node:test";
import assert from "node:assert/strict";
import rule from "../../plugins/vergil/scripts/rules/05-no-sign-in-check.mjs";
import { blankComments } from "../../plugins/vergil/scripts/lib/code.mjs";
import { project } from "../helpers/project.mjs";

const run = (files) => rule.run(project(files)).map((f) => [f.file, f.line, f.confidence]);
const lines = (...l) => l.join("\n");

test("should flag: a Next.js route that inserts with no sign-in check (please confirm)", () => {
  const route = lines(
    'import { createClient } from "@/lib/supabase/server";',
    "export async function GET() { return Response.json([]); }",
    "export async function POST(req: Request) {",
    "  const body = await req.json();",
    '  await createClient().from("reviews").insert(body);',
    "}",
  );
  const out = rule.run(project({ "app/api/reviews/route.ts": route }));
  assert.deepEqual(out.map((f) => [f.file, f.line, f.confidence]), [["app/api/reviews/route.ts", 3, "confirm"]]);
  assert.match(out[0].what, /^POST \/api\/reviews changes data with no sign-in check$/);
});

test("should flag: Express routes, a server action, pages/api, Prisma, SQL, Firebase and MongoDB writes", () => {
  const files = {
    "server/index.js": lines(
      'app.get("/api/recipes", requireUser, list);',
      'app.post("/api/recipes", async (req, res) => {',
      '  await query("INSERT INTO recipes (title) VALUES ($1)", [req.body.title]);',
      "});",
      'router.delete("/api/recipes/:id", async (req, res) => {',
      "  await db.collection('recipes').deleteOne({ _id: req.params.id });",
      "});",
    ),
    "app/actions.ts": lines('"use server";', "export async function rename(id: string, name: string) {", "  await prisma.shop.update({ where: { id }, data: { name } });", "}"),
    "pages/api/notes.ts": lines("export default async function handler(req, res) {", "  await addDoc(collection(db, 'notes'), req.body);", "}"),
  };
  assert.deepEqual(run(files), [
    ["server/index.js", 2, "confirm"],
    ["server/index.js", 5, "confirm"],
    ["app/actions.ts", 2, "confirm"],
    ["pages/api/notes.ts", 1, "confirm"],
  ]);
});

test("should not flag: handlers that check who is signed in, in the usual ways", () => {
  const files = {
    "app/api/bookings/route.ts": lines(
      "export async function POST(request: Request) {",
      "  const { data: { user } } = await supabase.auth.getUser();",
      '  if (!user) return new Response("no", { status: 401 });',
      '  await supabase.from("bookings").insert({ user_id: user.id });',
      "}",
    ),
    "app/api/posts/route.ts": lines("export async function DELETE() {", "  const session = await getServerSession(authOptions);", "  await prisma.post.delete({ where: { id: 1 } });", "}"),
    "app/actions.ts": lines('"use server";', "export async function save(data) {", "  const { userId } = await auth();", "  await db.insert(notes).values(data);", "}"),
    "server/a.js": lines('app.post("/api/recipes", requireUser, async (req, res) => {', '  await query("INSERT INTO recipes (user_id) VALUES ($1)", [req.session.userId]);', "});"),
    "server/b.js": lines("app.use(requireAuth);", 'app.post("/api/x", async (req, res) => {', '  await query("DELETE FROM x WHERE id = $1", [req.params.id]);', "});"),
    "server/c.js": lines('router.put("/me", async (req, res) => {', "  if (!req.user) return res.sendStatus(401);", "  await User.updateOne({ _id: req.user.id }, req.body);", "});"),
  };
  assert.deepEqual(run(files), []);
});

test("should not flag: reading only, browser code, webhooks, tests and commented-out code", () => {
  const files = {
    "app/api/products/route.ts": lines("export async function GET() {", '  return Response.json(await supabase.from("products").select());', "}"),
    "src/pages/Book.tsx": lines("async function submit() {", '  await supabase.from("bookings").insert(form);', "}"),
    "app/api/stripe/webhook/route.ts": lines("export async function POST(req) {", '  await supabase.from("orders").insert({});', "}"),
    "app/api/pay/route.ts": lines("export async function POST(req) {", "  const event = stripe.webhooks.constructEvent(body, sig, secret);", '  await supabase.from("orders").update({ paid: true });', "}"),
    "server/old.js": lines("// app.post('/x', async (req, res) => {", "//   await query('DELETE FROM x');", "// });"),
    "test/routes.test.js": lines('app.post("/x", async () => {', '  await query("DELETE FROM x");', "});"),
    "server/hash.js": lines('app.post("/sign", async (req, res) => {', '  const h = createHash("sha256").update(req.body.text).digest("hex");', "  res.json({ h });", "});"),
  };
  assert.deepEqual(run(files), []);
});

test("comments are blanked, strings and line numbers are kept", () => {
  const code = lines('const url = "https://example.com"; // a note', "/* line one", "   line two */ const a = 1;", "const re = /https?:\\/\\//; // trailing");
  const out = blankComments(code);
  const kept = out.split("\n");
  assert.equal(kept.length, 4);
  assert.match(kept[0], /^const url = "https:\/\/example\.com";\s*$/);
  assert.match(kept[1], /^\s*$/);
  assert.match(kept[2], /^\s+const a = 1;$/);
  assert.match(kept[3], /^const re = \/https\?:\\\/\\\/\/;\s*$/);
});

// From the M1 task 3 code review.
test("a webhook in a file doesn't hide the other routes in it", () => {
  const server = lines(
    'app.post("/api/stripe-webhook", express.raw({ type: "application/json" }), async (req, res) => {',
    "  const event = stripe.webhooks.constructEvent(req.body, sig, secret);",
    '  await query("UPDATE orders SET paid = true WHERE id = $1", [event.data.object.id]);',
    "});",
    'app.post("/api/notes", async (req, res) => {',
    '  await query("DELETE FROM notes WHERE id = $1", [req.body.id]);',
    "});",
  );
  assert.deepEqual(run({ "server/index.js": server }), [["server/index.js", 5, "confirm"]]);
});

test("a sign-in step for one path covers only that path", () => {
  const server = lines(
    'app.use("/admin", requireAuth);',
    'app.post("/admin/products", async (req, res) => {',
    '  await query("INSERT INTO products (name) VALUES ($1)", [req.body.name]);',
    "});",
    'app.post("/api/notes", async (req, res) => {',
    '  await query("DELETE FROM notes WHERE id = $1", [req.body.id]);',
    "});",
  );
  assert.deepEqual(run({ "server/index.js": server }), [["server/index.js", 5, "confirm"]]);
});

test("should not flag: sign-in steps passed by name, under any of the usual names", () => {
  for (const name of ["requireAdmin", "verifyToken", "requireLogin", "isAdmin"]) {
    const server = lines(`router.post("/api/notes", ${name}, async (req, res) => {`, '  await query("DELETE FROM notes WHERE id = $1", [req.body.id]);', "});");
    assert.deepEqual(run({ "server/routes.js": server }), [], name);
    const shared = lines(`app.use(${name});`, 'app.post("/api/notes", async (req, res) => {', '  await query("DELETE FROM notes");', "});");
    assert.deepEqual(run({ "server/shared.js": shared }), [], `app.use(${name})`);
  }
});

test("should not flag: everyday code that only looks like a database write", () => {
  const route = lines(
    "export async function POST(req: Request) {",
    "  const ids = Array.from(new Set([1, 2]));",
    '  cache.delete("k");',
    '  const snap = await db.collection("x").get();',
    '  headers.set("a", "b");',
    "  return Response.json({ ids, n: snap.size });",
    "}",
  );
  assert.deepEqual(run({ "app/api/tidy/route.ts": route }), []);
});

// From the M1 task 3 security review.
test("a token in a route path is masked in the report, and odd text is cut short", () => {
  const token = "123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw";
  const server = lines(`app.post("/bot${token}", async (req, res) => {`, '  await query("INSERT INTO messages (body) VALUES ($1)", [req.body.text]);', "});");
  const [f] = rule.run(project({ "server/bot.js": server }));
  assert.ok(f, "still flagged");
  assert.ok(!f.what.includes(token) && !f.what.includes("AAHdqTcvCH1v"), f.what);
  const long = lines(`app.post("/x${" NOTE".repeat(50)}", async (req, res) => {`, '  await query("DELETE FROM x");', "});");
  assert.ok(rule.run(project({ "server/x.js": long }))[0].what.length < 140);
});
