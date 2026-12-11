// Supabase Edge Functions read as server code (checks 5 to 12), and AI services called with fetch (check 8).
// Added in M4 (decision 12) after the safety-net round missed an Edge Function calling OpenAI with fetch.
// Each "should not flag" case has a twin without its safeguard that must be flagged.
import { test } from "node:test";
import assert from "node:assert/strict";
import signIn from "../../plugins/vergil/scripts/rules/05-no-sign-in-check.mjs";
import price from "../../plugins/vergil/scripts/rules/06-price-from-browser.mjs";
import webhook from "../../plugins/vergil/scripts/rules/07-webhook-signature.mjs";
import ai from "../../plugins/vergil/scripts/rules/08-ai-no-limit.mjs";
import built from "../../plugins/vergil/scripts/rules/09-built-from-input.mjs";
import html from "../../plugins/vergil/scripts/rules/10-html-as-is.mjs";
import logs from "../../plugins/vergil/scripts/rules/11-secrets-in-logs.mjs";
import safety from "../../plugins/vergil/scripts/rules/12-safety-switch-off.mjs";
import { handlers } from "../../plugins/vergil/scripts/lib/routes.mjs";
import { project } from "../helpers/project.mjs";

const lines = (...l) => l.join("\n");
const run = (rule, files) => rule.run(project(files)).map((f) => [f.file, f.line, f.confidence]);
const fn = (name) => `supabase/functions/${name}/index.ts`;
/** An Edge Function in the shape Claude and Lovable write: CORS first, then the work. */
const edge = (...body) =>
  lines(
    'const cors = { "Access-Control-Allow-Origin": "*" };',
    "Deno.serve(async (req) => {",
    '  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });',
    ...body,
    "});",
  );

// ---- Reading Edge Functions ----

test("Edge Functions: one handler per function, at the serve call; old-style serve() too", () => {
  const h = handlers(fn("hair-ideas"), edge("  return new Response('hi');"));
  assert.deepEqual(h.map((x) => [x.line, x.name, x.method]), [[2, 'the Edge Function "hair-ideas"', "ANY"]]);
  const old = lines('import { serve } from "https://deno.land/std@0.168.0/http/server.ts";', "", "serve(async (req) => new Response('hi'));");
  assert.deepEqual(handlers(fn("old"), old).map((x) => x.line), [3]);
});

test("Edge Functions, not handlers: shared code, an index.ts with no serve call, other folders, other serve methods", () => {
  const serving = edge("  return new Response('hi');");
  assert.deepEqual(handlers("supabase/functions/_shared/index.ts", serving), []);
  assert.deepEqual(handlers("supabase/functions/_shared/cors.ts", serving), []);
  assert.deepEqual(handlers(fn("helpers"), "export const cors = {};"), []);
  assert.deepEqual(handlers("supabase/functions/a/lib/index.ts", serving), []);
  assert.deepEqual(handlers("src/functions/a/index.ts", serving), []);
  assert.deepEqual(handlers(fn("x"), "httpServer.serve(handler);\nthis.serve(1);"), []);
});

test("Edge Functions: one that routes with app.post(…) (Hono) is read route by route", () => {
  const hono = lines("const app = new Hono();", 'app.get("/notes", (c) => c.json([]));', 'app.post("/notes", async (c) => c.json({}));', "Deno.serve(app.fetch);");
  assert.deepEqual(handlers(fn("notes"), hono).map((x) => x.name), ["GET /notes", "POST /notes"]);
});

test("Edge Functions: 'serve (' in a message isn't the serve call; 'const server = Deno.serve(' is (code review)", () => {
  assert.deepEqual(handlers(fn("bread"), lines('const msg = "We serve (fresh) bread";', "Deno.serve(() => 1);")).map((x) => x.line), [2]);
  const named = lines('const msg = "We serve (fresh) bread";', "", "const server = Deno.serve(async (req) => new Response(msg));");
  assert.deepEqual(handlers(fn("bread"), named).map((x) => x.line), [3]);
});

test("Edge Functions: a line like routes.get(name) or app.delete() isn't a route, so the function stays whole (code review)", () => {
  const f = edge('  await supabase.from("notes").insert({ text: "x" });', "  routes.get(new URL(req.url).pathname)?.(req);", "  app.delete();");
  assert.deepEqual(handlers(fn("notes"), f).map((x) => [x.line, x.method]), [[2, "ANY"]]);
  assert.deepEqual(run(signIn, { [fn("notes")]: f }), [[fn("notes"), 2, "confirm"]]);
});

test("Edge Functions: an exported helper's arguments aren't taken as the browser's, as a server action's are (code review)", () => {
  const f = lines(
    "export function lineItems(items) { return items; }",
    "Deno.serve(async (req) => {",
    '  const items = await supabase.from("cart").select("price");',
    "  await stripe.checkout.sessions.create({ line_items: [{ price_data: { unit_amount: items[0].price } }] });",
    "});",
  );
  assert.deepEqual(run(price, { [fn("cart")]: f }), []);
  const fromForm = lines("Deno.serve(async (req) => {", "  const form = await req.formData();", "  const amount = Number(form.get('amount'));", "  await stripe.paymentIntents.create({ amount, currency: 'eur' });", "});");
  assert.deepEqual(run(price, { [fn("form")]: fromForm }), [[fn("form"), 4, "likely"]]);
});

test("Edge Functions: an odd folder name is cleaned like a route path", () => {
  const [h] = handlers(`supabase/functions/bot${"a1".repeat(12)}/index.ts`, edge(""));
  assert.match(h.name, /^the Edge Function "bot/);
  assert.ok(!h.name.includes("a1".repeat(12)), "a long random-looking part is masked");
});

// ---- Check 5 ----

test("check 5, should flag: an Edge Function that saves data with no sign-in check (please confirm)", () => {
  const f = edge("  const { email } = await req.json();", '  await supabase.from("newsletter").insert({ email });', "  return new Response('ok');");
  assert.deepEqual(run(signIn, { [fn("subscribe")]: f }), [[fn("subscribe"), 2, "confirm"]]);
});

test("check 5, should not flag: the same function checking the user with supabase.auth.getUser()", () => {
  const f = edge(
    '  const supabase = createClient(url, anon, { global: { headers: { Authorization: req.headers.get("Authorization")! } } });',
    "  const { data: { user } } = await supabase.auth.getUser();",
    "  if (!user) return new Response('Unauthorized', { status: 401 });",
    '  await supabase.from("loyalty").insert({ user_id: user.id });',
    "  return new Response('ok');",
  );
  assert.deepEqual(run(signIn, { [fn("loyalty")]: f }), []);
});

// ---- Check 6 ----

test("check 6, should flag: an Edge Function charging an amount from the request; should not flag: a fixed price", () => {
  const charge = (amount) =>
    edge("  const { amountCents } = await req.json();", "  const session = await stripe.checkout.sessions.create({", `    line_items: [{ price_data: { currency: 'eur', unit_amount: ${amount} }, quantity: 1 }],`, "  });");
  assert.deepEqual(run(price, { [fn("pay")]: charge("amountCents") }), [[fn("pay"), 6, "likely"]]);
  assert.deepEqual(run(price, { [fn("pay")]: charge("DEPOSIT_CENTS") }), []);
});

// ---- Check 7 ----

test("check 7, should flag: a Stripe webhook Edge Function with no signature check; should not flag: constructEventAsync", () => {
  const hook = (read) =>
    edge(`  const event = ${read};`, '  if (event.type === "checkout.session.completed") {', '    await supabase.from("bookings").update({ paid: true }).eq("id", event.data.object.metadata.booking_id);', "  }");
  assert.deepEqual(run(webhook, { [fn("stripe-webhook")]: hook("await req.json()") }), [[fn("stripe-webhook"), 2, "likely"]]);
  const verified = hook('await stripe.webhooks.constructEventAsync(await req.text(), req.headers.get("stripe-signature")!, secret, undefined, provider)');
  assert.deepEqual(run(webhook, { [fn("stripe-webhook")]: verified }), []);
});

// ---- Check 8 ----

const openai = (...extra) =>
  edge(
    '  const apiKey = Deno.env.get("OPENAI_API_KEY");',
    ...extra,
    '  const res = await fetch("https://api.openai.com/v1/chat/completions", {',
    '    method: "POST", headers: { Authorization: `Bearer ${apiKey}` },',
    "    body: JSON.stringify({ model: 'gpt-4o-mini', messages: [] }),",
    "  });",
    "  return new Response(await res.text());",
  );

test("check 8, should flag: an Edge Function calling OpenAI with fetch and no limit (the safety-net round's miss)", () => {
  assert.deepEqual(run(ai, { [fn("hair-ideas")]: openai() }), [[fn("hair-ideas"), 2, "likely"]]);
});

test("check 8, should not flag: the same function with a limit", () => {
  const limited = openai('  const { success } = await ratelimit.limit(req.headers.get("x-forwarded-for") ?? "anon");', "  if (!success) return new Response('Too many', { status: 429 });");
  assert.deepEqual(run(ai, { [fn("hair-ideas")]: limited }), []);
});

test("check 8, should flag: the address in a constant, in a template, other AI services, and a Next.js route using fetch", () => {
  const files = {
    [fn("a")]: lines('const OPENAI_URL = "https://api.openai.com/v1/chat/completions";', "Deno.serve(async (req) => {", "  const r = await fetch(OPENAI_URL, { method: 'POST' });", "});"),
    [fn("b")]: lines("const BASE = `https://api.anthropic.com/v1`;", "Deno.serve(async (req) => {", "  const r = await fetch(`${BASE}/messages`, { method: 'POST' });", "});"),
    [fn("c")]: edge("  await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-pro:generateContent?key=${key}`, {});"),
    [fn("d")]: edge("  await fetch('https://openrouter.ai/api/v1/chat/completions', {});"),
    [fn("e")]: edge("  await fetch(`https://${resource}.openai.azure.com/openai/deployments/x`, {});"),
    "app/api/describe/route.ts": lines(
      "export async function POST(request: Request) {",
      "  const { title } = await request.json();",
      '  const res = await fetch("https://api.anthropic.com/v1/messages", { method: "POST" });',
      "  return Response.json(await res.json());",
      "}",
    ),
  };
  assert.deepEqual(run(ai, files).map(([f]) => f), [fn("a"), fn("b"), fn("c"), fn("d"), fn("e"), "app/api/describe/route.ts"]);
});

test("check 8, should flag: an address built from a named one, a settings fallback, a path straight after the host (code review)", () => {
  const files = {
    [fn("a")]: lines('const BASE = "https://api.openai.com/v1";', "Deno.serve(async (req) => {", "  const url = `${BASE}/chat/completions`;", "  await fetch(url, {});", "});"),
    [fn("b")]: lines("Deno.serve(async (req) => {", '  const AI_URL = Deno.env.get("AI_URL") ?? "https://api.anthropic.com/v1/messages";', "  await fetch(AI_URL, {});", "});"),
    [fn("c")]: edge("  await fetch(`https://api.openai.com${PATH}`, {});"),
    [fn("d")]: lines('const BASE = "https://api.groq.com/openai/v1";', "Deno.serve(async (req) => {", '  await fetch(BASE + "/chat/completions", {});', "});"),
  };
  assert.deepEqual(run(ai, files).map(([f]) => f), [fn("a"), fn("b"), fn("c"), fn("d")]);
});

test("check 8, should not flag: the free addresses (listing models, moderation); should flag: Gemini's generate under /models/", () => {
  const files = {
    [fn("models")]: edge('  await fetch("https://api.openai.com/v1/models", {});'),
    [fn("mod")]: edge('  await fetch("https://api.openai.com/v1/moderations", { method: "POST" });'),
    [fn("named")]: lines('const MODELS = "https://api.openai.com/v1/models";', "Deno.serve(async (req) => {", "  await fetch(MODELS);", "});"),
  };
  assert.deepEqual(run(ai, files), []);
  const gemini = edge("  await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {});");
  assert.deepEqual(run(ai, { [fn("g")]: gemini }).map(([f]) => f), [fn("g")]);
});

test("check 8, should flag: a shared helper that calls the AI with fetch, used by an Edge Function", () => {
  const helper = lines("export async function chat(messages) {", '  const r = await fetch("https://api.openai.com/v1/chat/completions", { method: "POST" });', "  return r.json();", "}");
  const user = (...l) => lines('import { chat } from "../_shared/openai.ts";', "Deno.serve(async (req) => {", "  const { q } = await req.json();", ...l, "  return Response.json(await chat([q]));", "});");
  assert.deepEqual(run(ai, { "supabase/functions/_shared/openai.ts": helper, [fn("ask")]: user() }), [[fn("ask"), 2, "likely"]]);
  assert.deepEqual(run(ai, { "supabase/functions/_shared/openai.ts": helper, [fn("ask")]: user("  if (!(await checkUsage(req))) return new Response('Limit', { status: 429 });") }), []);
});

test("check 8, should not flag: fetch to other services, a page linking to an AI site, look-alike addresses", () => {
  const files = {
    [fn("sms")]: edge("  await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, { method: 'POST' });"),
    [fn("email")]: edge('  await fetch("https://api.resend.com/emails", { method: "POST" });'),
    [fn("fake")]: edge('  await fetch("https://api.openai.com.evil.example/v1", {});', '  await fetch("https://notapi.openai.company/x", {});'),
    [fn("link")]: edge('  return Response.json({ help: "https://api.openai.com/docs" });'),
    [fn("param")]: edge("  const { url } = await req.json();", "  await fetch(url);"),
    "src/pages/About.tsx": 'export default () => <a href="https://api.openai.com">AI</a>;',
  };
  assert.deepEqual(run(ai, files), []);
});

// ---- Check 9 ----

test("check 9, should flag: an Edge Function building SQL from the request; should not flag: placeholders", () => {
  const query = (q) => edge("  const { name } = await req.json();", `  const rows = await client.query(${q});`);
  assert.deepEqual(run(built, { [fn("search")]: query("`SELECT * FROM classes WHERE name = '${name}'`") }).map(([f]) => f), [fn("search")]);
  assert.deepEqual(run(built, { [fn("search")]: query('"SELECT * FROM classes WHERE name = $1", [name]') }), []);
});

// ---- Check 11 ----

test("check 11, should flag: a secret setting read with Deno.env.get in a log line; should not flag: whether it's set", () => {
  const f = (arg) => edge(`  console.log("stripe key", ${arg});`);
  assert.deepEqual(run(logs, { [fn("pay")]: f('Deno.env.get("STRIPE_SECRET_KEY")') }), [[fn("pay"), 4, "sure"]]);
  assert.deepEqual(run(logs, { [fn("pay")]: f("Deno.env.get('STRIPE_SECRET_KEY').trim()") }), [[fn("pay"), 4, "sure"]]);
  for (const ok of ['!!Deno.env.get("STRIPE_SECRET_KEY")', 'Deno.env.get("STRIPE_SECRET_KEY") ? "set" : "missing"', 'Deno.env.get("STRIPE_SECRET_KEY")?.length', 'Deno.env.get("SITE_URL")']) {
    assert.deepEqual(run(logs, { [fn("pay")]: f(ok) }), [], ok);
  }
});

// ---- Check 12 ----

test("check 12, should flag: an Edge Function echoing the visitor's origin with credentials; should not flag: without credentials", () => {
  const cors = (...extra) => lines("Deno.serve(async (req) => {", '  const headers = { "Access-Control-Allow-Origin": req.headers.get("origin") ?? "*",', ...extra, "  };", "});");
  assert.deepEqual(run(safety, { [fn("api")]: cors('    "Access-Control-Allow-Credentials": "true",') }), [[fn("api"), 2, "sure"]]);
  assert.deepEqual(run(safety, { [fn("api")]: cors() }), []);
});

// ---- False alarms from the second safety-net round (2026-11-17), fixed afterwards: tuned on that round ----

const hmacCheck = lines(
  "async function verifyStripeSignature(payload: string, header: string, secret: string) {",
  "  const v1 = header.split(',').find((p) => p.startsWith('v1='))?.slice(3);",
  "  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);",
  "  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(`${t}.${payload}`));",
  "  return constantTimeEqual(hex(mac), v1);",
  "}",
);
const stripeHook = (verify) =>
  lines(
    "Deno.serve(async (req) => {",
    '  const signature = req.headers.get("stripe-signature");',
    "  const payload = await req.text();",
    verify,
    "  const event = JSON.parse(payload);",
    '  if (event.type === "checkout.session.completed") await markPaid(event);',
    "});",
  );

test("check 7, should not flag: a Stripe signature checked by hand with an HMAC, in the file or in an imported helper", () => {
  const verify = "  if (!(await verifyStripeSignature(payload, signature!, secret))) return new Response('Invalid', { status: 400 });";
  assert.deepEqual(run(webhook, { [fn("stripe-webhook")]: lines(hmacCheck, stripeHook(verify)) }), []);
  const helper = lines(`export ${hmacCheck}`);
  const user = lines('import { verifyStripeSignature } from "../_shared/stripe.ts";', stripeHook(verify));
  assert.deepEqual(run(webhook, { "supabase/functions/_shared/stripe.ts": helper, [fn("stripe-webhook")]: user }), []);
  // Node's crypto, in a Next.js route.
  const node = lines(
    'import { createHmac } from "node:crypto";',
    "export async function POST(req: Request) {",
    '  const sig = req.headers.get("stripe-signature");',
    "  const v1 = sig.split(',').find((p) => p.startsWith('v1='));",
    "  const expected = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');",
    '  if (event.type === "invoice.paid") {}',
    "}",
  );
  assert.deepEqual(run(webhook, { "app/api/stripe/webhook/route.ts": node }), []);
});

test("check 7, should flag: the header read but nothing computed, or a helper that computes nothing", () => {
  const verify = "  if (!(await verifyStripeSignature(payload, signature!, secret))) return new Response('Invalid', { status: 400 });";
  assert.equal(run(webhook, { [fn("stripe-webhook")]: stripeHook("  if (!signature) return new Response('Missing', { status: 400 });") }).length, 1);
  const fake = "export async function verifyStripeSignature() { return true; }";
  const user = lines('import { verifyStripeSignature } from "../_shared/stripe.ts";', stripeHook(verify));
  assert.equal(run(webhook, { "supabase/functions/_shared/stripe.ts": fake, [fn("stripe-webhook")]: user }).length, 1);
  // An HMAC elsewhere in the app doesn't count for a file that doesn't use it.
  assert.equal(run(webhook, { "supabase/functions/_shared/stripe.ts": lines(`export ${hmacCheck}`), [fn("stripe-webhook")]: stripeHook("") }).length, 1);
});

test("check 8, should not flag: an AI route only admins can reach; should flag: one any signed-in member can use", () => {
  const route = (gate) =>
    lines(
      'import Anthropic from "@anthropic-ai/sdk";',
      "export async function POST() {",
      "  const { data: { user } } = await supabase.auth.getUser();",
      gate,
      "  const msg = await anthropic.messages.create({ model: 'claude-haiku-5-5', max_tokens: 300, messages: [] });",
      "}",
    );
  for (const gate of [
    "  if (!user || !(await isAdmin(supabase))) return new Response('No', { status: 403 });",
    "  if (user?.app_metadata?.role !== 'admin') return new Response('No', { status: 404 });",
    "  if (!isAdminEmail(user.email)) return new Response('No', { status: 403 });",
    "  if (!(await getAdminUser())) return new Response('No', { status: 404 });",
  ]) {
    assert.deepEqual(run(ai, { "app/api/admin/summary/route.ts": route(gate) }), [], gate);
  }
  assert.equal(run(ai, { "app/api/summary/route.ts": route("  if (!user) return new Response('Sign in', { status: 401 });") }).length, 1);
  assert.equal(run(ai, { "app/api/summary/route.ts": route("  const admin = user?.app_metadata?.role;") }).length, 1);
});

test("check 10, should not flag: fixed CSS or text in a const; should flag: a const built from a value, or a let", () => {
  const page = (decl, use = "PRINT_STYLES") => lines(decl, "export default function Page() {", `  return <style dangerouslySetInnerHTML={{ __html: ${use} }} />;`, "}");
  assert.deepEqual(run(html, { "app/timetable/page.tsx": page("const PRINT_STYLES = `\n  @media print {\n    .no-print { display: none; }\n  }\n`;") }), []);
  assert.deepEqual(run(html, { "app/timetable/page.tsx": page('const PRINT_STYLES = "body { color: black }";') }), []);
  assert.equal(run(html, { "app/timetable/page.tsx": page("const PRINT_STYLES = `${userCss} body {}`;") }).length, 1);
  assert.equal(run(html, { "app/timetable/page.tsx": page('let PRINT_STYLES = "a";') }).length, 1);
  assert.equal(run(html, { "app/timetable/page.tsx": page("const PRINT_STYLES = bio;") }).length, 1);
});

test("check 5, should not flag: a sign-in check in a helper of the same file; should flag: a helper that doesn't check", () => {
  const route = (helper) =>
    lines(
      helper,
      "export async function DELETE(request: Request) {",
      "  const { supabase, user } = await signedIn();",
      '  await supabase.from("waitlist").delete().eq("user_id", user.id);',
      "}",
    );
  const checks = "async function signedIn() {\n  const supabase = createClient();\n  const { data: { user } } = await supabase.auth.getUser();\n  return { supabase, user };\n}";
  assert.deepEqual(run(signIn, { "app/api/waitlist/route.ts": route(checks) }), []);
  const arrow = "const signedIn = async (): Promise<Ctx> => {\n  const { data: { user } } = await createClient().auth.getUser();\n  return { user };\n};";
  assert.deepEqual(run(signIn, { "app/api/waitlist/route.ts": route(arrow) }), []);
  assert.equal(run(signIn, { "app/api/waitlist/route.ts": route("async function signedIn() {\n  return { supabase: createClient(), user: null };\n}") }).length, 1);
  // A checking helper that the handler doesn't call doesn't count.
  const unused = lines(checks.replace("signedIn", "other"), "export async function DELETE() {", '  await supabase.from("waitlist").delete().eq("id", 1);', "}");
  assert.equal(run(signIn, { "app/api/waitlist/route.ts": unused }).length, 1);
});

// ---- The code review of those fixes (2026-11-17) ----

test("check 10, should flag: fixed text carried on by the next line, a name fixed in one place and not another (code review)", () => {
  const use = (decl) => lines(decl, "export default function Page() {", "  return <div dangerouslySetInnerHTML={{ __html: html }} />;", "}");
  assert.equal(run(html, { "a.tsx": use("const html = `<p>NAME</p>`\n  .replace('NAME', bio);") }).length, 1);
  assert.equal(run(html, { "a.tsx": use('const html = "<p>"\n  + bio;') }).length, 1);
  const twoFunctions = lines('function A() { const html = "<b>hi</b>"; return html; }', "function B({ bio }) {", "  const html = bio;", "  return <div dangerouslySetInnerHTML={{ __html: html }} />;", "}");
  assert.equal(run(html, { "a.tsx": twoFunctions }).length, 1);
  const prop = lines('const html = "<b>hi</b>";', "export function Bio({ html }) {", "  return <div dangerouslySetInnerHTML={{ __html: html }} />;", "}");
  assert.equal(run(html, { "a.tsx": prop }).length, 1);
  assert.deepEqual(run(html, { "a.tsx": use('const html = "<b>hi</b>"\nexport const x = 1;') }), [], "a line break that ends the statement");
});

test("check 8, should flag: an admin client or an admin check that turns nobody away (code review)", () => {
  const route = (...body) => lines('import OpenAI from "openai";', "export async function POST() {", ...body, "  await openai.chat.completions.create({ model: 'gpt-4o-mini', messages: [] });", "}");
  assert.equal(run(ai, { "app/api/chat/route.ts": route("  const db = getAdminClient();") }).length, 1);
  assert.equal(run(ai, { "app/api/chat/route.ts": route("  const showCost = isAdmin(user);") }).length, 1);
  assert.equal(run(ai, { "app/api/chat/route.ts": route("  if (user?.app_metadata?.role === 'admin') debug = true;") }).length, 1);
  assert.equal(run(ai, { "app/api/chat/route.ts": route("  if (!isAdmin(user)) console.log('not admin');") }).length, 1);
  assert.deepEqual(run(ai, { "app/api/chat/route.ts": route("  await requireAdmin();") }), []);
  assert.deepEqual(run(ai, { "app/api/chat/route.ts": route("  if (!isAdmin(user)) {\n    return new Response('No', { status: 403 });\n  }") }), []);
  assert.deepEqual(run(ai, { "app/admin/page.tsx": lines('"use server";', route("  if (!(await getAdminUser())) notFound();")) }), []);
});

test("check 7, should flag: an HMAC for something else, a helper with the same file name elsewhere; should not flag: the { name: 'HMAC' } form (code review)", () => {
  const verify = "  if (!(await verifyStripeSignature(payload, signature!, secret))) return new Response('Invalid', { status: 400 });";
  const receipt = lines("import { createHmac } from 'node:crypto';", stripeHook("  const token = createHmac('sha256', SECRET).update(orderId).digest('hex');"));
  assert.equal(run(webhook, { [fn("stripe-webhook")]: receipt }).length, 1, "no v1= part: not a Stripe signature check");
  const user = lines('import { verifyStripeSignature } from "@/lib/stripe/utils";', stripeHook(verify));
  const files = { "lib/slack/utils.ts": lines(`export ${hmacCheck}`, "const v1 = parts.get('v1');"), "lib/stripe/utils.ts": "export async function verifyStripeSignature() { return true; }", [fn("stripe-webhook")]: user };
  assert.equal(run(webhook, files).length, 1, "the helper with the HMAC is lib/slack/utils, not the one imported");
  const objectForm = lines(
    "async function check(payload, header, secret) {",
    "  const v1 = header.split(',').find((p) => p.startsWith('v1='));",
    "  const mac = await crypto.subtle.sign({ name: 'HMAC' }, key, enc.encode(payload));",
    "}",
    stripeHook("  if (!(await check(payload, signature, secret))) return new Response('Invalid', { status: 400 });"),
  );
  assert.deepEqual(run(webhook, { [fn("stripe-webhook")]: objectForm }), []);
});

test("check 5, should not flag: a helper with a TypeScript return type holding braces (code review)", () => {
  const typed = lines(
    "async function signedIn(): Promise<{ user: User | null; supabase: Client }> {",
    "  const supabase = createClient();",
    "  const { data: { user } } = await supabase.auth.getUser();",
    "  return { supabase, user };",
    "}",
    "export async function DELETE(request: Request) {",
    "  const { supabase, user } = await signedIn();",
    '  await supabase.from("waitlist").delete().eq("user_id", user.id);',
    "}",
  );
  assert.deepEqual(run(signIn, { "app/api/waitlist/route.ts": typed }), []);
  const arrowType = typed.replace("async function signedIn(): Promise<{ user: User | null; supabase: Client }> {", "const signedIn = async (): Promise<{ user: User | null }> => {");
  assert.deepEqual(run(signIn, { "app/api/waitlist/route.ts": arrowType }), []);
  // A helper that only says it checks, with an apostrophe in a string, doesn't stretch over the next function.
  const stretch = lines("function label() { return \"Don't\"; }", "async function later() { await supabase.auth.getUser(); }", "export async function DELETE() {", "  label();", '  await supabase.from("waitlist").delete().eq("id", 1);', "}");
  assert.equal(run(signIn, { "app/api/waitlist/route.ts": stretch }).length, 1);
});

// ---- The security review of those fixes (2026-11-17) ----

test("check 10, should flag: a parameter, loop variable or state with the name of a fixed const (security review)", () => {
  const cases = {
    "chat.js": lines('const message = "<em>No messages yet</em>";', "chat.innerHTML = message;", 'socket.on("chat", (message) => {', "  chat.innerHTML += message;", "});"),
    "fetch.js": lines('const html = "<p>Loading</p>";', "box.innerHTML = html;", "fetch(url).then((r) => r.text()).then((html) => { box.innerHTML = html; });"),
    "fn.js": lines('const content = "<p>Hi</p>";', "function showComment(content) { el.innerHTML = content; }"),
    "loop.js": lines('const item = "<li>none</li>";', "for (const item of comments) list.innerHTML += item;"),
    "state.tsx": lines('const html = "<b>x</b>";', "function Bio() {", '  const [html, setHtml] = useState("");', "  return <div dangerouslySetInnerHTML={{ __html: html }} />;", "}"),
  };
  for (const [path, text] of Object.entries(cases)) assert.ok(run(html, { [path]: text }).length >= 1, path);
  // Still fine: the fixed const used only where it is put into the page, even twice.
  const ok = lines("const PRINT_STYLES = `@media print { nav { display: none } }`;", "export function A() { return <style dangerouslySetInnerHTML={{ __html: PRINT_STYLES }} />; }", "export function B() { return <style dangerouslySetInnerHTML={{ __html: PRINT_STYLES }} />; }");
  assert.deepEqual(run(html, { "a.tsx": ok }), []);
});

test("check 8, should flag: a role the user can set (user_metadata, the request), and a requireAdmin definition (security review)", () => {
  const route = (...body) => lines('import OpenAI from "openai";', "export async function POST(req) {", ...body, "  await openai.chat.completions.create({ model: 'gpt-4o', messages: [] });", "}");
  assert.equal(run(ai, { "app/api/ai/route.ts": route('  if (user?.user_metadata?.role !== "admin") return new Response("no", { status: 403 });') }).length, 1);
  assert.equal(run(ai, { "app/api/ai/route.ts": route("  const { role } = await req.clone().json();", '  if (role !== "admin") return new Response("no", { status: 403 });') }).length, 1);
  const definedOnly = lines(route("  const x = 1;"), "async function requireAdmin() { /* not called */ }");
  assert.equal(run(ai, { "app/api/ai/route.ts": definedOnly }).length, 1);
});

test("check 7, should flag: a checking function that is never called, or another export of the helper (security review)", () => {
  const helper = lines(`export ${hmacCheck}`, "export async function markPaid(id: string) { await db.update(id); }");
  const callsOther = lines('import { verifyStripeSignature, markPaid } from "../_shared/stripe.ts";', stripeHook("  if (!signature) return new Response('missing', { status: 400 });").replace("await markPaid(event)", "await markPaid(event.id)"));
  assert.equal(run(webhook, { "supabase/functions/_shared/stripe.ts": helper, [fn("stripe-webhook")]: callsOther }).length, 1);
  const neverCalled = lines(hmacCheck, stripeHook("  if (!signature) return new Response('missing', { status: 400 });"));
  assert.equal(run(webhook, { [fn("stripe-webhook")]: neverCalled }).length, 1);
  // A Next.js route with the check written inline still counts; a helper below it that isn't called doesn't.
  const inline = lines(
    'import { createHmac } from "node:crypto";',
    "export async function POST(req: Request) {",
    '  const sig = req.headers.get("stripe-signature")!;',
    "  const v1 = sig.split(',').find((p) => p.startsWith('v1='));",
    "  if (createHmac('sha256', secret).update(`${t}.${body}`).digest('hex') !== v1) return new Response('bad', { status: 400 });",
    '  if (event.type === "invoice.paid") {}',
    "}",
  );
  assert.deepEqual(run(webhook, { "app/api/stripe/route.ts": inline }), []);
  const below = lines(
    'import { createHmac } from "node:crypto";',
    "export async function POST(req: Request) {",
    '  const sig = req.headers.get("stripe-signature");',
    '  if (event.type === "invoice.paid") {}',
    "}",
    "function verify(sig, body) { const v1 = sig.split(',').find((p) => p.startsWith('v1=')); return createHmac('sha256', s).update(body).digest('hex') === v1; }",
  );
  assert.equal(run(webhook, { "app/api/stripe/route.ts": below }).length, 1);
});

// ---- Check 8: a limiter written by hand (the third safety-net round, 2026-11-18) ----

/** The shape Haiku wrote twice: a counter in the same file, then a gate that answers 429 before the AI call. */
const counted = (gate) =>
  lines(
    "const hits = new Map<string, { count: number; resetAt: number }>();",
    "function overLimit(ip: string): boolean {",
    "  const e = hits.get(ip);",
    "  if (!e) { hits.set(ip, { count: 1, resetAt: Date.now() + 60_000 }); return false; }",
    "  e.count += 1;",
    "  return e.count > 5;",
    "}",
    "Deno.serve(async (req) => {",
    '  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";',
    gate,
    '  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent", { method: "POST" });',
    "  return new Response(await res.text());",
    "});",
  );

test("check 8, should not flag: a limiter written by hand that turns the visitor away with 429", () => {
  for (const gate of [
    '  if (overLimit(ip)) return json({ error: "Too many requests, try again in a minute" }, 429);',
    '  if (isRateLimited(ip)) {\n    return json({ error: "Too many requests, wait a minute and try again" }, 429);\n  }',
    '  if ((hits.get(ip)?.count ?? 0) > 5) return new Response("Slow down", { status: 429 });',
    '  if (tooMany(ip)) throw new HttpError(429, "Too many requests");',
  ]) {
    assert.deepEqual(run(ai, { [fn("quiz")]: counted(gate) }), [], gate);
  }
});

test("check 8, should flag: the same function with no gate, or one that only passes on the AI provider's own 429", () => {
  const flagged = [[fn("quiz"), 8, "likely"]];
  for (const gate of [
    "  overLimit(ip);",
    '  if (overLimit(ip)) console.log("busy", 429);',
    '  if (overLimit(ip)) return json({ error: "Not allowed" }, 403);',
    '  const r = await fetch("https://api.openai.com/v1/models"); if (r.status === 429) return new Response("busy", { status: 429 });',
    '  try { await warm(); } catch (err) { if (err.status === 429) return json({ error: "busy" }, 429); }',
    '  if (!r.ok) return json({ error: "busy" }, 429);',
  ]) {
    assert.deepEqual(run(ai, { [fn("quiz")]: counted(gate) }), flagged, gate);
  }
});
