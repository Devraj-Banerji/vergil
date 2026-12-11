// M7: the last security review of the tuning fixes (2026-11-24). Each hole it found is a test here, both ways, with the
// reviewer's own shapes. Backslashes are built with fromCharCode so no editing step can change them.
import { test } from "node:test";
import assert from "node:assert/strict";
import key from "../../plugins/vergil/scripts/rules/01-secret-in-code.mjs";
import webhook from "../../plugins/vergil/scripts/rules/07-webhook-signature.mjs";
import logs from "../../plugins/vergil/scripts/rules/11-secrets-in-logs.mjs";
import safety from "../../plugins/vergil/scripts/rules/12-safety-switch-off.mjs";
import { secretOnLine, maskSecrets } from "../../plugins/vergil/scripts/lib/secrets.mjs";
import { rand } from "../helpers/sample.mjs";
import { project } from "../helpers/project.mjs";

const BS = String.fromCharCode(92);
const NL = String.fromCharCode(10);
const lines = (...l) => l.join(NL);
const body = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC" + rand("pem", 40);
const run = (rule, files) => rule.run(project(files)).map((f) => [f.file, f.line, f.confidence]);
const whats = (rule, files) => rule.run(project(files)).map((f) => f.what);

test("private keys written as joined strings, continuations, arrays, PGP blocks and after blank lines are found", () => {
  const shapes = {
    "a.ts": lines(`const k = "-----BEGIN RSA PRIVATE KEY-----${BS}n" +`, `  "${body}${BS}n" +`, `  "-----END RSA PRIVATE KEY-----";`),
    "b.ts": lines(`const k = "-----BEGIN PRIVATE KEY-----" +`, `  "${body}" +`, `  "-----END PRIVATE KEY-----";`),
    "c.ts": lines(`const k = ["-----BEGIN PRIVATE KEY-----${BS}n",`, `  "${body}${BS}n",`, `  "-----END PRIVATE KEY-----"].join("");`),
    "d.ts": lines("const k = `-----BEGIN PRIVATE KEY-----", "", body, "-----END PRIVATE KEY-----`;"),
    "e.ts": lines("const k = `-----BEGIN PGP PRIVATE KEY BLOCK-----", "Version: OpenPGP 4", "", body, "-----END PGP PRIVATE KEY BLOCK-----`;"),
  };
  for (const [file, text] of Object.entries(shapes)) assert.deepEqual(whats(key, { [file]: text }), ["private key"], file);
  // Stand-ins still aren't keys.
  for (const text of [`const k = "-----BEGIN PRIVATE KEY-----${BS}ntest${BS}n-----END PRIVATE KEY-----";`, "// -----BEGIN PRIVATE KEY-----", "const k = '-----BEGIN PRIVATE KEY-----vertex-test-key';"]) {
    assert.deepEqual(whats(key, { "x.ts": lines(text, "// not a key") }), [], text);
  }
});

test("hand-picked secrets that contain their name are flagged and masked; names and translations still aren't", () => {
  for (const line of ['secret: "MySuperSecretKey"', 'const SESSION_SECRET = "bakerySessionSecretKey";', 'const JWT_SECRET = "MyJwtSecretKey";', 'password: "MyBakeryPassword"', 'adminPassword: "TheAdminPassword"', 'const JWT_SECRET = "ChangeThisInProduction";']) {
    assert.equal(secretOnLine(line, { path: "src/a.ts" })?.confidence, "likely", line);
    assert.ok(!maskSecrets(line).includes(/"([^"]+)"/.exec(line)[1]), `masked: ${line}`);
  }
  for (const line of ["refreshToken = 'refreshToken',", "tokens: 'nameTokens',", 'const clientSecret = "クライアントシークレット";']) {
    assert.equal(secretOnLine(line, { path: "src/a.ts" }), null, line);
  }
  assert.deepEqual(run(key, { "src/locales/es.ts": 'export default { password: "Contraseña" };' }), [], "a code translation file");
});

test("check 7: an unsigned Stripe webhook is never hidden by a nearby sign-in check; a page managing webhooks is left alone", () => {
  const event = lines('  const event = JSON.parse(req.body);', '  if (event.type === "checkout.session.completed") await db.order.update({ where: { id: event.data.object.id }, data: { paid: true } });');
  const express = (use) => lines("const app = express();", use, 'app.post("/api/stripe/webhook", async (req, res) => {', event, "  res.sendStatus(200);", "});");
  for (const use of ["app.use((req, res, next) => { res.locals.user = req.user; next(); });", 'app.use(passport.authenticate("session"));']) {
    assert.equal(run(webhook, { "server/index.ts": express(use) }).length, 1, use);
  }
  const manage = lines("export async function POST(req: Request) {", "  const session = await getServerSession(authOptions);", "  if (!session) return new Response(null, { status: 401 });", "  await db.webhook.create({ data: { url, events: ['invoice.paid'] } });", "}");
  assert.deepEqual(run(webhook, { "app/api/webhooks/route.ts": manage }), []);
  const named = lines("export default async function webhook(req, res) {", "  await db.invoice.update({ where: { id: req.body.invoiceId }, data: { paid: true } });", "  res.status(200).end();", "}");
  assert.equal(run(webhook, { "pages/api/paddle/webhook.ts": named }).length, 1, "the handler's own name isn't a check");
  const checked = named.replace("await db.invoice.update", 'if (req.headers.authorization !== `Bearer ${process.env.RC}`) return res.status(401).end();\n  await db.invoice.update');
  assert.deepEqual(run(webhook, { "pages/api/paddle/webhook.ts": checked }), [], "a checked header");
  const polar = lines("export async function POST(req: Request) {", "  const event = validateEvent(await req.text(), req.headers, process.env.POLAR_WEBHOOK_SECRET);", "  await db.subscription.update({ where: { id: event.data.id }, data: { status: event.data.status } });", "}");
  assert.deepEqual(run(webhook, { "app/api/polar/webhook/route.ts": polar }), [], "a provider's verifier");
});

test("check 11: a joined value logs the secret; helper names are skipped only for an app's own log helpers", () => {
  const f = (body) => ({ "server/a.ts": lines("export function go(key, user, pw, token) {", body, "}") });
  assert.deepEqual(run(logs, f('  console.log("headers", { Authorization: "Bearer " + key });')), [["server/a.ts", 2, "sure"]]);
  assert.deepEqual(run(logs, f('  console.log("h", { password: true && pw });')), [["server/a.ts", 2, "sure"]]);
  assert.deepEqual(run(logs, f('  console.log("ok", { hasKey: !!key });')), [], "only whether it's there");
  // Flagged; "likely" since M8 (a bare "token" with nothing about signing in around it).
  assert.deepEqual(run(logs, f("  verbose ? console.log(token) : send({ a: 1 });")), [["server/a.ts", 2, "likely"]], "a ternary after console.log");
  assert.deepEqual(run(logs, { "server/l.ts": lines("interface L {", "  logError(message: string, token: string): void;", "}") }), [], "a TypeScript signature");
});

test("check 12: an https.Agent near a database import stays sure; a database connection asks to confirm", () => {
  const agent = lines('import { db } from "./db";', "const agent = new https.Agent({ rejectUnauthorized: false });", "export const pay = () => fetch(PAYMENTS, { agent });");
  assert.deepEqual(run(safety, { "server/pay.ts": agent }), [["server/pay.ts", 2, "sure"]]);
  assert.deepEqual(run(safety, { "server/db.ts": "export const pool = new Pool({ connectionString, ssl: { rejectUnauthorized: false } });" }), [["server/db.ts", 1, "confirm"]]);
});
