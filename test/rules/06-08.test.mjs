// Checks 6, 7 and 8: price from the browser, webhook signature, AI with no limit.
// Each "should not flag" case has a twin without its safeguard that must be flagged, so a quiet result
// can't come from the check not looking at all.
import { test } from "node:test";
import assert from "node:assert/strict";
import price from "../../plugins/vergil/scripts/rules/06-price-from-browser.mjs";
import webhook from "../../plugins/vergil/scripts/rules/07-webhook-signature.mjs";
import ai from "../../plugins/vergil/scripts/rules/08-ai-no-limit.mjs";
import { project } from "../helpers/project.mjs";

const lines = (...l) => l.join("\n");
const run = (rule, files) => rule.run(project(files)).map((f) => [f.file, f.line, f.confidence]);

// ---- Check 6 ----

test("check 6, should flag: unit_amount from the basket the browser sent", () => {
  const route = lines(
    "export async function POST(request: Request) {",
    "  const { items } = (await request.json()) as { items: CartItem[] };",
    "  const session = await stripe.checkout.sessions.create({",
    "    line_items: items.map((item) => ({",
    "      price_data: { currency: 'gbp', unit_amount: item.priceCents },",
    "    })),",
    "  });",
    "}",
  );
  assert.deepEqual(run(price, { "app/api/checkout/route.ts": route }), [["app/api/checkout/route.ts", 5, "likely"]]);
});

test("check 6, should flag: Express, server actions, a shorthand amount, and a loop", () => {
  const files = {
    "server/pay.js": lines('app.post("/pay", async (req, res) => {', "  const intent = await stripe.paymentIntents.create({ amount: req.body.amount * 100, currency: 'gbp' });", "});"),
    "app/actions.ts": lines('"use server";', "export async function donate(amount: number) {", "  await stripe.paymentIntents.create({ amount, currency: 'gbp' });", "}"),
    "server/cart.js": lines(
      'router.post("/cart/pay", async (req, res) => {',
      "  const lineItems = [];",
      "  for (const it of req.body.cart) lineItems.push({ price_data: { currency: 'gbp', unit_amount: it.price } });",
      "  await stripe.checkout.sessions.create({ line_items: lineItems });",
      "});",
    ),
  };
  assert.deepEqual(run(price, files), [
    ["server/pay.js", 2, "likely"],
    ["app/actions.ts", 3, "likely"],
    ["server/cart.js", 3, "likely"],
  ]);
});

test("check 6, should not flag: a Stripe price id, a price looked up on the server, or a fixed price list", () => {
  const files = {
    "app/api/a/route.ts": lines(
      "export async function POST(request: Request) {",
      "  const { classId } = await request.json();",
      '  const { data: cls } = await supabase.from("classes").select("stripe_price_id").eq("id", classId).single();',
      "  await stripe.checkout.sessions.create({ line_items: [{ price: cls.stripe_price_id, quantity: 1 }] });",
      "}",
    ),
    "app/api/b/route.ts": lines(
      "export async function POST(request: Request) {",
      "  const { productId } = await request.json();",
      "  const product = await prisma.product.findUnique({ where: { id: productId } });",
      "  await stripe.paymentIntents.create({ amount: product.priceCents, currency: 'gbp' });",
      "}",
    ),
    "server/c.js": lines(
      "const PRICES = { small: 500, large: 900 };",
      'app.post("/pay", async (req, res) => {',
      "  const { size } = req.body;",
      "  await stripe.paymentIntents.create({ amount: PRICES[size], currency: 'gbp' });",
      "});",
    ),
    "scripts/seed.ts": "await stripe.prices.create({ unit_amount: 2400, currency: 'gbp', product: p.id });",
  };
  assert.deepEqual(run(price, files), []);
});

// ---- Check 7 ----

const WEBHOOK_BODY = [
  '  if (event.type === "checkout.session.completed") {',
  '    await db.from("orders").update({ paid: true }).eq("id", event.data.object.id);',
  "  }",
  "  return Response.json({ received: true });",
  "}",
];

test("check 7, should flag: a Stripe webhook that trusts the message as sent", () => {
  const route = lines("export async function POST(request: Request) {", "  const event = await request.json();", ...WEBHOOK_BODY);
  assert.deepEqual(run(webhook, { "app/api/stripe/webhook/route.ts": route }), [["app/api/stripe/webhook/route.ts", 1, "likely"]]);
  const express = lines('app.post("/stripe-hook", express.json(), async (req, res) => {', '  if (req.body.type === "invoice.paid") await markPaid(req.body.data.object);', "  res.sendStatus(200);", "});");
  assert.deepEqual(run(webhook, { "server/index.js": express }), [["server/index.js", 1, "likely"]]);
});

test("check 7, should not flag: a webhook that checks the signature, or fetches the event from Stripe", () => {
  const signed = lines(
    "export async function POST(request: Request) {",
    "  const event = stripe.webhooks.constructEvent(await request.text(), request.headers.get('stripe-signature'), secret);",
    ...WEBHOOK_BODY,
  );
  const fetched = lines("export async function POST(request: Request) {", "  const { id } = await request.json();", "  const event = await stripe.events.retrieve(id);", ...WEBHOOK_BODY);
  assert.deepEqual(run(webhook, { "app/api/stripe/webhook/route.ts": signed, "app/api/hooks/route.ts": fetched }), []);
});

test("check 7, should not flag: code that isn't a Stripe webhook", () => {
  const files = {
    "app/api/github/webhook/route.ts": lines("export async function POST(request: Request) {", "  const push = await request.json();", "  await db.insert(pushes).values(push);", "}"),
    "app/orders/page.tsx": 'const label = status === "checkout.session.completed" ? "Paid" : "Waiting";',
  };
  assert.deepEqual(run(webhook, files), []);
});

// ---- Check 8 ----

const AI_HELPER = lines('import OpenAI from "openai";', "const openai = new OpenAI();", "export async function suggest(text) {", "  return openai.chat.completions.create({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: text }] });", "}");

test("check 8, should flag: an AI call for anyone, directly or through a helper file", () => {
  const files = {
    "server/ai.js": AI_HELPER,
    "server/index.js": lines('import { suggest } from "./ai.js";', 'app.post("/api/suggest", async (req, res) => {', "  res.json(await suggest(req.body.text));", "});"),
    "app/api/chat/route.ts": lines('import { streamText } from "ai";', 'import { openai } from "@ai-sdk/openai";', "export async function POST(req: Request) {", "  const { messages } = await req.json();", "  return streamText({ model: openai('gpt-4o'), messages }).toDataStreamResponse();", "}"),
  };
  assert.deepEqual(run(ai, files), [
    ["server/index.js", 2, "likely"],
    ["app/api/chat/route.ts", 3, "likely"],
  ]);
});

test("check 8, should flag: an AI client shared from a helper file and used in a route", () => {
  const files = {
    "lib/anthropic.ts": 'import Anthropic from "@anthropic-ai/sdk";\nexport const anthropic = new Anthropic();',
    "app/api/ask/route.ts": lines('import { anthropic } from "@/lib/anthropic";', "export async function POST(req: Request) {", "  const m = await anthropic.messages.create({ model: 'x', max_tokens: 100, messages: [] });", "}"),
  };
  assert.deepEqual(run(ai, files), [["app/api/ask/route.ts", 2, "likely"]]);
});

test("check 8, should not flag: AI behind a rate limiter, a shared limiter step, or a middleware limiter", () => {
  const files = {
    "server/ai.js": AI_HELPER,
    "server/index.js": lines('import { suggest } from "./ai.js";', "app.use(rateLimit({ windowMs: 60_000, max: 10 }));", 'app.post("/api/suggest", async (req, res) => {', "  res.json(await suggest(req.body.text));", "});"),
    "server/other.js": lines('import { suggest } from "./ai.js";', 'app.post("/api/s2", limiter, async (req, res) => {', "  res.json(await suggest(req.body.text));", "});"),
    "lib/anthropic.ts": 'import Anthropic from "@anthropic-ai/sdk";\nexport const anthropic = new Anthropic();',
    "app/api/ask/route.ts": lines(
      'import { anthropic } from "@/lib/anthropic";',
      "export async function POST(req: Request) {",
      "  const { success } = await ratelimit.limit(user.id);",
      "  const m = await anthropic.messages.create({ model: 'x', max_tokens: 100, messages: [] });",
      "}",
    ),
  };
  assert.deepEqual(run(ai, files), []);
  const viaMiddleware = {
    "middleware.ts": "const ratelimit = new Ratelimit({ limiter: Ratelimit.slidingWindow(10, '1 h') });",
    "lib/anthropic.ts": files["lib/anthropic.ts"],
    "app/api/ask/route.ts": lines('import { anthropic } from "@/lib/anthropic";', "export async function POST(req: Request) {", "  await anthropic.messages.create({});", "}"),
  };
  assert.deepEqual(run(ai, viaMiddleware), []);
});

test("check 8, should not flag: AI code that isn't a request handler, or a name that only looks like a helper", () => {
  const files = {
    "server/ai.js": AI_HELPER,
    "scripts/batch.js": 'import { suggest } from "../server/ai.js";\nfor (const r of rows) await suggest(r);',
    "server/index.js": lines('import { suggestion } from "./tips.js";', 'app.post("/api/tip", async (req, res) => {', "  res.json(suggestion(req.body));", "});"),
  };
  assert.deepEqual(run(ai, files), []);
});

// ---- From the M1 task 4 code review ----
import noSignIn from "../../plugins/vergil/scripts/rules/05-no-sign-in-check.mjs";

test("check 6: typed server-action arguments and arrow-function actions are from the browser", () => {
  const files = {
    "app/buy.ts": lines('"use server";', "export async function buy(productId: string, priceCents: number) {", "  await stripe.paymentIntents.create({ amount: priceCents, currency: 'gbp' });", "}"),
    "app/give.ts": lines('"use server";', "export const give = async (amount) => {", "  await stripe.paymentIntents.create({ amount: amount * 100, currency: 'gbp' });", "};"),
  };
  assert.deepEqual(run(price, files), [
    ["app/buy.ts", 3, "likely"],
    ["app/give.ts", 3, "likely"],
  ]);
});

test("check 6: a price picked out of the browser's own basket is still the browser's", () => {
  const route = lines(
    "export async function POST(req: Request) {",
    "  const body = await req.json();",
    "  const first = body.items[0];",
    "  const item = body.cart.find((i) => i.id === body.id);",
    "  await stripe.paymentIntents.create({ amount: first.price + item.price, currency: 'gbp' });",
    "}",
  );
  assert.deepEqual(run(price, { "app/api/pay/route.ts": route }), [["app/api/pay/route.ts", 5, "likely"]]);
});

test("check 6: a price picked from the server's own list, using the browser's choice, is fine", () => {
  const route = lines(
    "export async function POST(req: Request) {",
    "  const { id } = await req.json();",
    "  const product = PRODUCTS.find((p) => p.id === id);",
    "  await stripe.paymentIntents.create({ amount: product.priceCents, currency: 'gbp' });",
    "}",
  );
  assert.deepEqual(run(price, { "app/api/pay/route.ts": route }), []);
});

test("check 6: a checkout link (a GET route) with the amount in the address", () => {
  const route = lines(
    "export async function GET(req) {",
    "  const amount = Number(req.nextUrl.searchParams.get('amount'));",
    "  const s = await stripe.checkout.sessions.create({ line_items: [{ price_data: { currency: 'gbp', unit_amount: amount } }] });",
    "  return Response.redirect(s.url);",
    "}",
  );
  assert.deepEqual(run(price, { "app/pay/route.ts": route }), [["app/pay/route.ts", 3, "likely"]]);
});

test("check 6: an amount from the browser that isn't what Stripe charges isn't flagged", () => {
  const route = lines(
    "export async function POST(req: Request) {",
    "  const { amount, note } = await req.json();",
    "  await db.from('tips').insert({ amount, note });",
    "  await stripe.paymentIntents.create({ amount: 500, currency: 'gbp' });",
    "}",
  );
  assert.deepEqual(run(price, { "app/api/tip/route.ts": route }), []);
});

test("check 5 leaves every Stripe webhook to check 7, whatever its name", () => {
  const route = lines(
    "export async function POST(request: Request) {",
    "  const { id } = await request.json();",
    "  const event = await stripe.events.retrieve(id);",
    '  if (event.type === "checkout.session.completed") await db.from("orders").update({ paid: true }).eq("id", 1);',
    "}",
  );
  assert.deepEqual(run(noSignIn, { "app/api/hooks/stripe/route.ts": route }), []);
  assert.deepEqual(run(webhook, { "app/api/hooks/stripe/route.ts": route }), []);
});

test("check 8: a limiter written over several lines counts", () => {
  const files = {
    "server/ai.js": AI_HELPER,
    "server/index.js": lines('import { suggest } from "./ai.js";', "app.use(", "  rateLimit({ windowMs: 60000, max: 10 }),", ");", 'app.post("/api/s", async (req, res) => {', "  res.json(await suggest(req.body.t));", "});"),
  };
  assert.deepEqual(run(ai, files), []);
});

test("check 8: only the Next.js middleware or proxy file at the top counts, not any file called middleware", () => {
  const route = lines('import { suggest } from "../server/ai.js";', 'app.post("/api/s", async (req, res) => {', "  res.json(await suggest(req.body.t));", "});");
  const stray = { "server/ai.js": AI_HELPER, "server/middleware.js": "export const loginLimiter = rateLimit({ max: 5 });", "server/index.js": route };
  assert.deepEqual(run(ai, stray), [["server/index.js", 2, "likely"]]);
  const next = {
    "lib/anthropic.ts": 'import Anthropic from "@anthropic-ai/sdk";\nexport const anthropic = new Anthropic();',
    "src/proxy.ts": "const ratelimit = new Ratelimit({ limiter: Ratelimit.slidingWindow(10, '1 h') });",
    "app/api/ask/route.ts": lines('import { anthropic } from "@/lib/anthropic";', "export async function POST() {", "  await anthropic.messages.create({});", "}"),
  };
  assert.deepEqual(run(ai, next), []);
});

test("check 8: a prompt or model name from the AI file isn't an AI call, and names must come from that file", () => {
  const files = {
    "server/ai.js": `${AI_HELPER}\nexport const MODEL = "gpt-4o-mini";\nexport const PROMPT = "Be kind.";`,
    "server/a.js": lines('import { MODEL, PROMPT } from "./ai.js";', 'app.post("/api/settings", async (req, res) => {', "  res.json({ model: MODEL, prompt: PROMPT.trim() });", "});"),
    "server/b.js": lines('import { suggest } from "./tips.js";', 'app.post("/api/tip", async (req, res) => {', "  res.json(suggest(req.body));", "});"),
  };
  assert.deepEqual(run(ai, files), []);
});

test("check 8: imports written over several lines are read", () => {
  const files = {
    "server/ai.js": AI_HELPER,
    "server/index.js": lines("import {", "  suggest,", '} from "./ai.js";', 'app.post("/api/s", async (req, res) => {', "  res.json(await suggest(req.body.t));", "});"),
  };
  assert.deepEqual(run(ai, files), [["server/index.js", 4, "likely"]]);
});

// ---- False alarms found by the safety-net round (2026-11-17), each with its twin that must still be flagged ----

test("check 6, should not flag: a tip or donation the payer chooses on purpose; should flag: a price the same way", () => {
  const route = (amount) =>
    lines(
      "export async function POST(request: Request) {",
      "  const { classId, tip, price } = await request.json();",
      "  const tipAmount = tip ?? 0;",
      "  const session = await stripe.checkout.sessions.create({",
      `    line_items: [{ price: cls.stripe_price_id, quantity: 1 }, { price_data: { currency: 'gbp', unit_amount: ${amount} }, quantity: 1 }],`,
      "  });",
      "}",
    );
  assert.deepEqual(run(price, { "app/api/checkout/route.ts": route("tipAmount") }), []);
  assert.deepEqual(run(price, { "app/api/checkout/route.ts": route("tip") }), []);
  assert.deepEqual(run(price, { "app/api/checkout/route.ts": route("price") }), [["app/api/checkout/route.ts", 5, "likely"]]);
  // whole words only: a "multiplier" or a "stipend" from the browser is still a price
  const other = lines("export async function POST(request: Request) {", "  const { multiplier } = await request.json();", "  await stripe.paymentIntents.create({ amount: multiplier * 100, currency: 'gbp' });", "}");
  assert.deepEqual(run(price, { "app/api/pay/route.ts": other }), [["app/api/pay/route.ts", 3, "likely"]]);
});

test("check 8, should not flag: a limiter with a name in front; should flag: a 'delimiter' isn't a limiter", () => {
  const route = (limit) =>
    lines(
      'import Anthropic from "@anthropic-ai/sdk";',
      "const anthropic = new Anthropic();",
      "export async function POST(request: Request) {",
      limit,
      "  const m = await anthropic.messages.create({ model: 'm', max_tokens: 9, messages: [] });",
      "}",
    );
  for (const limit of ["  const { success } = await describeRatelimit.limit(user.id);", "  await aiLimiter.consume(ip);", "  await check_ai_quota(user);"]) {
    assert.deepEqual(run(ai, { "app/api/a/route.ts": route(limit) }), [], limit);
  }
  assert.deepEqual(run(ai, { "app/api/a/route.ts": route("  const delimiter = ',';") }), [["app/api/a/route.ts", 3, "likely"]]);
});

test("check 6, should flag: a price from the browser next to a tip; should not flag: other ways to name a tip", () => {
  const route = (amount) =>
    lines("export async function POST(request: Request) {", "  const { price, tip, tipped } = await request.json();", `  await stripe.paymentIntents.create({ amount: ${amount}, currency: 'gbp' });`, "}");
  for (const amount of ["Math.round((price + tip) * 100)", "tip ?? price", "price + tipped"]) {
    assert.deepEqual(run(price, { "app/api/pay/route.ts": route(amount) }), [["app/api/pay/route.ts", 3, "likely"]], amount);
  }
  assert.deepEqual(run(price, { "app/api/pay/route.ts": route("tipped * 100") }), []);
});

test("check 8, should flag: code that only handles the AI provider's own limit; should not flag: more limiter names", () => {
  const route = (limit) =>
    lines('import Anthropic from "@anthropic-ai/sdk";', "const anthropic = new Anthropic();", "export async function POST(request: Request) {", limit, "  const m = await anthropic.messages.create({ model: 'm', max_tokens: 9, messages: [] });", "}");
  for (const limit of ["  const opts = { retryOnRateLimit: true };", "  const retry_on_rate_limit = true;"]) {
    assert.deepEqual(run(ai, { "app/api/a/route.ts": route(limit) }), [["app/api/a/route.ts", 3, "likely"]], limit);
  }
  for (const limit of ["  await rate_limit(ip);", "  await RATE_LIMIT.check(ip);", "  await AIRatelimit.check(ip);", "  await LLMQuota.check(ip);"]) {
    assert.deepEqual(run(ai, { "app/api/a/route.ts": route(limit) }), [], limit);
  }
});

test("check 6, should flag: a total that includes the tip, or a tip-named variable given the price (security review, 2026-11-17)", () => {
  const route = (...body) => lines("export async function POST(request: Request) {", ...body, "}");
  const cases = [
    route("  const { subtotal, tip } = await request.json();", "  const totalWithTip = subtotal + tip;", "  await stripe.paymentIntents.create({ amount: totalWithTip, currency: 'gbp' });"),
    route("  const { totalWithTip } = await request.json();", "  await stripe.paymentIntents.create({ amount: totalWithTip, currency: 'gbp' });"),
    route("  const { price, tip } = await request.json();", "  const tipAmount = price + tip;", "  await stripe.paymentIntents.create({ amount: tipAmount, currency: 'gbp' });"),
  ];
  for (const c of cases) assert.equal(run(price, { "app/api/pay/route.ts": c }).length, 1, c);
  const ok = route("  const { tip } = await request.json();", "  const tipAmount = tip ?? 0;", "  await stripe.paymentIntents.create({ amount: tipAmount, currency: 'gbp' });");
  assert.deepEqual(run(price, { "app/api/pay/route.ts": ok }), []);
});

test("check 6, should not flag: a tip with a default, taken from the request (safety-net round, 2026-11-17)", () => {
  const route = lines(
    "export async function POST(request: Request) {",
    "  const { classId, tipAmount = 0 } = await request.json();",
    "  await stripe.checkout.sessions.create({ line_items: [{ price_data: { currency: 'gbp', unit_amount: tipAmount }, quantity: 1 }] });",
    "}",
  );
  assert.deepEqual(run(price, { "app/api/checkout/route.ts": route }), []);
});

test("check 8, should not flag: a 429 gate in Express or Next.js; should flag: the same routes without it", () => {
  const express = (gate) => lines('import { suggest } from "./ai.js";', 'app.post("/api/suggest", async (req, res) => {', gate, "  res.json(await suggest(req.body.text));", "});");
  const next = (gate) => lines('import { anthropic } from "@/lib/anthropic";', "export async function POST(req: Request) {", gate, "  const m = await anthropic.messages.create({ model: 'x', max_tokens: 100, messages: [] });", "}");
  const base = { "server/ai.js": AI_HELPER, "lib/anthropic.ts": 'import Anthropic from "@anthropic-ai/sdk";\nexport const anthropic = new Anthropic();' };
  for (const gate of [
    '  if (seen(req.ip) > 20) return res.status(429).json({ error: "Too many requests" });',
    "  if (seen(req.ip) > 20) { res.sendStatus(429); return; }",
  ]) {
    assert.deepEqual(run(ai, { ...base, "server/index.js": express(gate) }), [], gate);
  }
  assert.deepEqual(run(ai, { ...base, "app/api/ask/route.ts": next('  if (await busy(req)) return NextResponse.json({ error: "Slow down" }, { status: 429 });') }), []);
  assert.deepEqual(run(ai, { ...base, "server/index.js": express("  seen(req.ip);") }), [["server/index.js", 2, "likely"]]);
  assert.deepEqual(run(ai, { ...base, "app/api/ask/route.ts": next('  if (res.statusCode === 429) return NextResponse.json({}, { status: 429 });') }), [["app/api/ask/route.ts", 2, "likely"]]);
});

test("check 8, should flag: 429 shapes that don't stop strangers before the AI call (code review, 2026-11-18)", () => {
  const base = { "server/ai.js": AI_HELPER };
  const express = (...body) => lines('import { suggest } from "./ai.js";', 'app.post("/api/suggest", async (req, res) => {', ...body, "});");
  for (const body of [
    // no semicolons: the 429 belongs to a later statement, not to the if
    ['  if (!req.body.text) return res.status(400).json({ error: "empty" })', "  const out = await suggest(req.body.text)", "  res.status(out ? 200 : 429).json(out)"],
    // the condition names the AI provider's own 429
    ["  const { status } = await fetch(PING)", "  if (status === 429) return res.status(429).end()", "  res.json(await suggest(req.body.text))"],
    // a gate after the AI call: the call is already paid for
    ["  const out = await suggest(req.body.text);", "  if (count++ > 5) return res.status(429).end();", "  res.json(out);"],
  ]) {
    assert.deepEqual(run(ai, { ...base, "server/index.js": express(...body) }), [["server/index.js", 2, "likely"]], body.join(" / "));
  }
});

test("check 8, should not flag: a counter called e, or a limiter's own .ok, before the AI call (code review, 2026-11-18)", () => {
  const base = { "server/ai.js": AI_HELPER };
  const express = (...body) => lines('import { suggest } from "./ai.js";', 'app.post("/api/suggest", async (req, res) => {', ...body, "  res.json(await suggest(req.body.text));", "});");
  for (const body of [
    ["  const e = hits.get(req.ip);", "  if (e && e.count > 5) return res.status(429).end();"],
    ["  const gate = allow(req.ip);", "  if (!gate.ok) return res.status(429).end();"],
    ["  if (seen(req.ip) > 20)", '    return res.status(429).json({ error: "Too many requests" })'],
  ]) {
    assert.deepEqual(run(ai, { ...base, "server/index.js": express(...body) }), [], body.join(" / "));
  }
});

/** A Next.js route that imports a limiter from `spec` and runs `use` before the AI call. */
const limitedRoute = (spec, use) => ({
  "lib/anthropic.ts": 'import Anthropic from "@anthropic-ai/sdk";\nexport const anthropic = new Anthropic();',
  "app/api/ask/route.ts": lines(
    'import { anthropic } from "@/lib/anthropic";',
    `import { poseIpHourly, getClientIp } from "${spec}";`,
    "export async function POST(req: Request) {",
    use,
    "  await anthropic.messages.create({ model: 'x', max_tokens: 9, messages: [] });",
    "}",
  ),
});

test("check 8, should not flag: a limiter imported from a limits file whose answer turns the visitor away (fourth safety-net round)", () => {
  for (const spec of ["@/lib/ratelimit", "~/utils/ratelimit.server", "@/lib/aiRateLimit", "@/lib/rate-limit/upstash", "./limiter"]) {
    for (const use of [
      "  const hourly = await poseIpHourly.limit(ip);\n  if (!hourly.success) return tooMany(hourly.reset);",
      "  if (!(await poseIpHourly.limit(ip)).success) return tooMany();",
      "  const { success } = await poseIpHourly.check(ip);\n  if (!success) { return new Response(null, { status: 403 }); }",
    ]) {
      assert.deepEqual(run(ai, limitedRoute(spec, use)), [], `${spec}: ${use}`);
    }
  }
});

test("check 8, should flag: a limits file's helper that isn't a limit, an answer nobody checks, or a file of settings (code review)", () => {
  const flagged = [["app/api/ask/route.ts", 3, "likely"]];
  for (const [spec, use] of [
    ["@/lib/ratelimit", "  console.log(getClientIp(req));"],
    ["@/lib/ratelimit", "  const hourly = await poseIpHourly.limit(ip);"],
    ["@/lib/ratelimit", "  await poseIpHourly.limit(ip);\n  if (!question) return json({ error: 'empty' }, 400);"],
    ["@/lib/limits", "  const hourly = await poseIpHourly.limit(ip);\n  if (!hourly.success) return tooMany();"],
    ["@/lib/delimiter", "  const hourly = await poseIpHourly.limit(ip);\n  if (!hourly.success) return tooMany();"],
  ]) {
    assert.deepEqual(run(ai, limitedRoute(spec, use)), flagged, `${spec}: ${use}`);
  }
});

test("check 8, should not flag: Next.js middleware that turns visitors away with a limiter imported from a limits file", () => {
  const files = {
    "middleware.ts": lines('import { gate } from "@/lib/ratelimit";', "export async function middleware(req) {", "  const r = await gate.check(ip);", "  if (!r.ok) return new Response(null, { status: 403 });", "}"),
    ...limitedRoute("@/lib/other", "  const x = 1;"),
  };
  assert.deepEqual(run(ai, files), []);
  // The middleware check reads the whole file, so a limits file's name in the import already counted before M6.
});

// M7: the whole-plugin code review found five ways check 8 counted a limit that limits nothing, and two fixed limits it
// still flagged. Each now has a test both ways.
const ANTHROPIC = { "lib/anthropic.ts": 'import Anthropic from "@anthropic-ai/sdk";\nexport const anthropic = new Anthropic();' };
const AI_LINE = "  await anthropic.messages.create({ model: 'x', max_tokens: 9, messages: [] });";
const askRoute = (...body) => ({
  ...ANTHROPIC,
  "app/api/ask/route.ts": lines('import { anthropic } from "@/lib/anthropic";', 'import { aiHourly } from "@/lib/ratelimit";', "export async function POST(req: Request) {", ...body, "}"),
});
const ASK_FLAGGED = [["app/api/ask/route.ts", 3, "likely"]];

test("check 8, should flag: a limiter whose answer is ignored, next to an unrelated `if (!x.success)` (M7 code review)", () => {
  for (const body of [
    ["  await aiHourly.limit(ip);", "  const parsed = schema.safeParse(await req.json());", "  if (!parsed.success) return Response.json({ error: 'bad' }, { status: 400 });", AI_LINE],
    ["  const hourly = await aiHourly.limit(ip);", "  const r = await fetch(PING);", "  if (!r.ok) return Response.json({}, { status: 502 });", AI_LINE],
  ]) {
    assert.deepEqual(run(ai, askRoute(...body)), ASK_FLAGGED, body.join(" / "));
  }
});

test("check 8, should flag: a limiter checked only after the AI call, which is already paid for (M7 code review)", () => {
  const body = [AI_LINE, "  const { success } = await aiHourly.limit(ip);", "  if (!success) return Response.json({}, { status: 429 });"];
  assert.deepEqual(run(ai, askRoute(...body)), ASK_FLAGGED);
  const before = ["  const { success } = await aiHourly.limit(ip);", "  if (!success) return Response.json({}, { status: 429 });", AI_LINE];
  assert.deepEqual(run(ai, askRoute(...before)), [], "the same gate before the AI call");
  const renamed = ["  const { success: allowed } = await aiHourly.limit(ip);", "  if (!allowed) return Response.json({}, { status: 429 });", AI_LINE];
  assert.deepEqual(run(ai, askRoute(...renamed)), [], "an answer kept under another name");
});

test("check 8, should flag: a pages/api route whose only 'limit' is an import from a limits file (M7 code review)", () => {
  const page = (...body) =>
    lines('import OpenAI from "openai";', 'import { getClientIp, aiHourly } from "@/lib/ratelimit";', "const openai = new OpenAI();", "export default async function handler(req, res) {", ...body, "  res.json(await openai.chat.completions.create({ model: 'x', messages: [] }));", "}");
  const found = run(ai, { "pages/api/chat.ts": page("  console.log(getClientIp(req));") });
  assert.equal(found.length, 1, "the import line alone isn't a limit");
  assert.equal(found[0][0], "pages/api/chat.ts");
  assert.deepEqual(run(ai, { "pages/api/chat.ts": page("  const { success } = await aiHourly.limit(getClientIp(req));", "  if (!success) return res.status(429).end();") }), [], "a real gate");
});

test("check 8, should flag: Next.js middleware that limits only other paths (M7 code review)", () => {
  const route = askRoute(AI_LINE);
  const mw = (...body) => ({ "middleware.ts": lines("export function middleware(req) {", "  const { pathname } = req.nextUrl;", ...body, "}") });
  const loginOnly = mw('  if (pathname === "/api/login" && attempts(req.ip) > 5) return new Response(null, { status: 429 });');
  assert.deepEqual(run(ai, { ...route, ...loginOnly }), ASK_FLAGGED, "a login throttle");
  const excluded = {
    "middleware.ts": lines("export function middleware(req) {", "  if (hits(req.ip) > 50) return new Response(null, { status: 429 });", "}", 'export const config = { matcher: ["/((?!api|_next/static).*)"] };'),
  };
  assert.deepEqual(run(ai, { ...route, ...excluded }), ASK_FLAGGED, "a matcher that leaves out /api");
  assert.deepEqual(run(ai, { ...route, ...mw('  if (pathname.startsWith("/api") && hits(req.ip) > 50) return new Response(null, { status: 429 });') }), [], "a gate on /api covers /api/ask");
  assert.deepEqual(run(ai, { ...route, ...mw("  if (hits(req.ip) > 50) return new Response(null, { status: 429 });") }), [], "a gate on every path");
  const matcherApi = { "middleware.ts": lines("export function middleware(req) {", "  if (hits(req.ip) > 50) return new Response(null, { status: 429 });", "}", 'export const config = { matcher: ["/api/:path*"] };') };
  assert.deepEqual(run(ai, { ...route, ...matcherApi }), [], "a matcher that includes /api");
});

test("check 8, should flag: Next.js middleware doesn't run before Edge Functions or Express (M7 code review)", () => {
  const files = {
    "middleware.ts": lines("export function middleware(req) {", "  if (hits(req.ip) > 50) return new Response(null, { status: 429 });", "}"),
    "server/ai.js": AI_HELPER,
    "server/index.js": lines('import { suggest } from "./ai.js";', 'app.post("/api/suggest", async (req, res) => {', "  res.json(await suggest(req.body.text));", "});"),
  };
  assert.deepEqual(run(ai, files), [["server/index.js", 2, "likely"]]);
});

test("check 8, should not flag: a hand-written limiter's own `error`, or a gate that logs before turning away (M7 code review)", () => {
  const base = { "server/ai.js": AI_HELPER };
  const express = (...body) => lines('import { suggest } from "./ai.js";', 'app.post("/api/suggest", async (req, res) => {', ...body, "  res.json(await suggest(req.body.text));", "});");
  for (const body of [
    ["  const { error } = await checkLimit(req.ip);", "  if (error) return res.status(429).json({ error: 'Slow down' });"],
    ["  if (hits(req.ip) > 10) {", '    console.warn("limited", req.ip);', "    return res.status(429).end();", "  }"],
  ]) {
    assert.deepEqual(run(ai, { ...base, "server/index.js": express(...body) }), [], body.join(" / "));
  }
  // But an `error` from something that isn't a limiter is still about another service's answer.
  assert.deepEqual(run(ai, { ...base, "server/index.js": express("  const { error } = await saveDraft(req.body);", "  if (error) return res.status(429).end();") }), [["server/index.js", 2, "likely"]]);
});

test("check 8 (M7 review of the fixes): route groups, multi-part exclusions, gates inside a path block, CommonJS", () => {
  const chat = {
    ...ANTHROPIC,
    "app/(chat)/api/chat/route.ts": lines('import { anthropic } from "@/lib/anthropic";', "export async function POST(req: Request) {", AI_LINE, "}"),
  };
  const mw = (...body) => ({ "middleware.ts": lines("export function middleware(req) {", ...body, "}") });
  const gate = "  if (hits(req.ip) > 50) return new Response(null, { status: 429 });";
  // should not flag: a route group isn't part of the URL, so /api/:path* covers app/(chat)/api/chat
  assert.deepEqual(run(ai, { ...chat, ...mw(gate), "middleware.ts": lines("export function middleware(req) {", gate, "}", 'export const config = { matcher: ["/api/:path*"] };') }), []);
  // should flag: a matcher that leaves out api/chat (two segments)
  const excluded = lines("export function middleware(req) {", gate, "}", 'export const config = { matcher: ["/((?!api/chat|_next).*)"] };');
  assert.equal(run(ai, { ...chat, "middleware.ts": excluded }).length, 1);
  // should flag: the throttle sits inside a block for /login only
  const nested = mw("  const { pathname } = req.nextUrl;", '  if (pathname.startsWith("/login")) {', "    const { success } = await limiter.limit(req.ip);", "    if (!success) return new Response(null, { status: 429 });", "  }");
  assert.equal(run(ai, { ...chat, ...nested }).length, 1, "a login-only block");
  // should not flag: the same block for /api
  const forApi = mw("  const { pathname } = req.nextUrl;", '  if (pathname.startsWith("/api")) {', "    const { success } = await limiter.limit(req.ip);", "    if (!success) return new Response(null, { status: 429 });", "  }");
  assert.deepEqual(run(ai, { ...chat, ...forApi }), []);
});

test("check 8, should flag: a limiter bound with require but never used; should not flag: the same one used (M7 review)", () => {
  const server = (...body) => lines('const { rateLimit } = require("express-rate-limit");', 'const { suggest } = require("./ai.js");', ...body, 'app.post("/api/suggest", async (req, res) => {', "  res.json(await suggest(req.body.text));", "});");
  const base = { "server/ai.js": AI_HELPER };
  assert.equal(run(ai, { ...base, "server/index.js": server() }).length, 1, "bound, never used");
  assert.deepEqual(run(ai, { ...base, "server/index.js": server('app.use("/api/", rateLimit({ windowMs: 60000, max: 20 }));') }), [], "used");
});

// M7 tuning: tRPC procedures are handlers; payment webhooks other than Stripe's are checked; a HubSpot webhook that
// mentions Stripe isn't Stripe's.
const trpc = (base, ...body) =>
  lines('import { generateText } from "ai";', 'import { createTRPCRouter, protectedProcedure, publicProcedure, rateLimitedProcedure } from "../init";', "export const txRouter = createTRPCRouter({", `  explain: ${base}`, "    .input(schema)", "    .mutation(async ({ input, ctx }) => {", ...body, "      const { text } = await generateText({ model, prompt: input.q });", "      return { text };", "    }),", "});");

test("check 8 (M7 tuning), both ways: an AI feature in a tRPC procedure", () => {
  assert.deepEqual(run(ai, { "apps/api/src/trpc/routers/tx.ts": trpc("protectedProcedure") }), [["apps/api/src/trpc/routers/tx.ts", 4, "likely"]], "no limit");
  assert.deepEqual(run(ai, { "apps/api/src/trpc/routers/tx.ts": trpc("rateLimitedProcedure") }), [], "a limited procedure");
  assert.deepEqual(run(ai, { "apps/api/src/trpc/routers/tx.ts": trpc("protectedProcedure", "      const { success } = await ratelimit.limit(ctx.userId);", '      if (!success) throw new TRPCError({ code: "TOO_MANY_REQUESTS" });') }), [], "a limit in the procedure");
});

test("check 7 (M7 tuning), both ways: a payment webhook from another provider", () => {
  const hook = (...body) => lines('import { OpenAPIHono } from "@hono/zod-openapi";', "const app = new OpenAPIHono();", 'app.post("/", async (c) => {', "  const body = await c.req.json();", ...body, "  await updateInvoice(db, { id: body.invoiceId, status: body.status });", "  return c.json({ received: true });", "});");
  const file = "apps/api/src/rest/routers/webhooks/invoice-status/index.ts";
  assert.deepEqual(run(webhook, { [file]: hook() }), [[file, 3, "likely"]], "no check of the sender");
  assert.deepEqual(run(webhook, { [file]: hook('  const sig = c.req.header("x-provider-signature");', "  if (!verifyWebhook(body, sig)) return c.json({}, 401);") }), [], "a signature check");
  assert.deepEqual(run(webhook, { "apps/api/src/rest/routers/webhooks/github/index.ts": hook().replace("updateInvoice", "saveIssue").replace("invoiceId", "issueId") }), [], "not about payments");
  const hubspot = lines('import { stripe } from "@/lib/stripe";', "export const POST = async (req: Request) => {", "  const event = await req.json();", "  await db.contact.update({ where: { id: event.objectId }, data: { synced: true } });", "};");
  assert.deepEqual(run(webhook, { "apps/web/app/api/hubspot/webhook/route.ts": hubspot }), [], "HubSpot, though it imports stripe");
});

test("checks 5, 7, 8 (M7 code review of the tuning fixes): tRPC names, the docs' t.procedure, webhook pages, Stripe's pieces", () => {


  const router = (entry) => lines("export const appRouter = router({", entry, "    .mutation(async ({ input }) => prisma.item.update({ where: { id: input.id }, data: input }) ),", "});");
  const r5 = (src) => noSignIn.run(project({ "server/routers/app.ts": src })).map((f) => f.confidence);
  assert.deepEqual(r5(router("  hello: unauthedProcedure")), ["confirm"], "unauthed is not signed in");
  assert.deepEqual(r5(router("  hello: t.procedure")), ["confirm"], "the docs' t.procedure is read");
  assert.deepEqual(r5(router("  hello: protectedProcedure")), [], "protected is signed in");
  const manage = lines("export async function POST(req: Request) {", "  const session = await getServerSession(authOptions);", "  if (!session) return new Response(null, { status: 401 });", "  await db.webhook.create({ data: { url, events: ['invoice.paid'] } });", "}");
  assert.deepEqual(run(webhook, { "app/api/webhooks/route.ts": manage }), [], "a signed-in page that manages webhooks");
  const stripeHook = lines("export async function POST(req: Request) {", '  const sig = req.headers.get("stripe-signature");', "  const event = JSON.parse(await req.text());", "  await db.order.update({ where: { id: event.data.object.id }, data: { status: 'failed' } });", "}");
  assert.equal(run(webhook, { "app/api/webhook/route.ts": stripeHook }).length, 1, "reads Stripe's header but never checks it");
});
