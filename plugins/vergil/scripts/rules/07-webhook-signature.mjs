// Check 7: the payment webhook doesn't check its signature. Stripe only, in version 0.1.
// A request handler that acts on Stripe events ("checkout.session.completed"…) or is a Stripe webhook by
// name, with no call to Stripe's signature check (constructEvent) and no fresh copy fetched from Stripe.
// Without Stripe's library (often in Supabase Edge Functions), apps check the signature by hand: they read the
// Stripe-Signature header, take its "v1=" part and compare it with an HMAC of the body. That counts (a false alarm
// in the second safety-net round, 2026-11-17) when the handler does it itself, or calls a function whose own body
// does it, written in the same file or exported by a helper file it imports. A checking function that is never
// called doesn't count, nor does another export of the helper file (security review, 2026-11-17).
import { finding } from "../lib/findings.mjs";
import { codeFiles, isStripeWebhook, STRIPE_VERIFIED, SIGN_IN_CHECK, importSpecs, importNames, calls, functions } from "../lib/routes.mjs";

/** The Stripe-Signature header, read by name. */
const SIGNATURE_HEADER = /["'`]stripe-signature["'`]/i;
/** An HMAC-SHA256 computed or checked: Web Crypto (Deno, browsers, Workers), either form, or Node's crypto. */
const HMAC = /\bcrypto\.subtle\.(?:sign|verify)\s*\(\s*(?:["'`]HMAC["'`]|\{\s*name\s*:\s*["'`]HMAC["'`])|\bcreateHmac\s*\(\s*["'`]sha256["'`]/i;
/** Stripe's signature part, "v1=…", picked out of the header. */
const STRIPE_V1 = /["'`]v1=?["'`]/;
/** Code that checks a Stripe signature by hand: an HMAC and Stripe's "v1" part, together. */
const checksByHand = (text) => HMAC.test(text) && STRIPE_V1.test(text);
/** The names of the functions in `text` whose own body checks a Stripe signature by hand. */
const checkers = (text) => functions(text).filter((f) => checksByHand(f.body)).map((f) => f.name);

/**
 * A handler's own code: its text without the bodies of the other functions written in it. A Next.js or Express
 * handler keeps its own function (the first one, where its text starts); an Edge Function's text is the whole file,
 * so every named function in it is someone else's.
 */
function ownCode(h) {
  const others = functions(h.text).filter((f, i) => h.edge || i > 0 || f.start > 40);
  let out = "";
  let at = 0;
  for (const f of others.sort((a, b) => a.start - b.start)) {
    if (f.start < at) continue; // inside one already taken out
    out += h.text.slice(at, f.start);
    at = f.end;
  }
  return out + h.text.slice(at);
}

/**
 * Payment webhooks from other providers (M7 tuning: a planted invoice-status webhook marked invoices paid on whatever
 * it was sent, and check 7 knew only Stripe): a POST handler in a webhook file or route that acts on payment words and
 * changes data, with no sign of checking where the message came from: a signature, an HMAC, a shared secret or token
 * compared, a provider's verify call.
 */
const WEBHOOK_PLACE = /webhook/i;
// Words or camelCase parts (updateInvoice, invoiceId, "paid"), not part of another word; "order" and "credits" are left
// out, being too common (orderBy: M7 code review).
const PAY = "(?:[Ii]nvoices?|[Pp]ayments?|[Pp]aid|[Ss]ubscriptions?|[Cc]harges?|[Cc]heckout|[Bb]illing|[Rr]efunds?|[Pp]ayouts?)";
const PAYMENT_WORDS = new RegExp(`(?<![a-z])${PAY}(?![a-z])`);
const CHANGES_DATA = /\.(?:update|insert|upsert|create|delete|save|set)\w*\s*\(|\bupdate\w*\s*\(|\binsert\w*\s*\(/;
// A real check of the sender: a verify call, an HMAC, a constant-time compare, or a signature, token or secret header
// read (a word "secret" somewhere isn't one: M7 code review).
// Also: a svix or standard-webhooks verifier (new Webhook(secret)), validateEvent(body, headers, secret) (Polar),
// and an authorization, signature or secret header read in any of the usual forms, then compared (Next's
// `(await headers()).get("x-webhook-secret")`, Express `req.headers.authorization`). Not the handler's own name
// "webhook" (`function webhook(` matched `Webhook(`: M7 security review).
const CHECKS_SENDER =
  /\bverify\w*\s*\(|\b(?:validate|unmarshal)\w*(?:Event|Webhook|Signature)\w*\s*\(|constructEvent|timingSafeEqual|createHmac|crypto\.subtle|\bsvix\b|\bnew\s+Webhook\s*\(|headers?\s*(?:\(\s*\))?\s*\)?\s*(?:\??\.get\s*\(|\s*\[)\s*["'`][\w-]*(?:signature|token|secret|authorization)|\.header\s*\(\s*["'`][\w-]*(?:signature|token|secret|authorization)|headers?\.(?:authorization|signature)\b/i;
/** A page managing webhooks: it checks who is signed in, refuses with 401 or 403, and doesn't act on an event's type. */
const managesWebhooks = (own) => SIGN_IN_CHECK.test(own) && /(?<![\w$.])40[13](?![\w$])|[Uu]nauthorized|[Ff]orbidden/.test(own) && !/\bevent\b[\s\S]{0,80}?\.type\b|\.type\s*===?\s*["'`]/.test(own);

export default {
  check: 7,
  id: "webhook-signature",
  title: "The payment webhook doesn't check its signature",
  consequence: "Anyone can send your app a fake \"payment received\" message and get what they didn't pay for.",
  run(project) {
    const out = [];
    const files = codeFiles(project);
    // Helper files with functions that check a Stripe signature by hand.
    const helpers = files.filter((f) => checksByHand(f.text)).map((f) => ({ path: f.path, names: new Set(checkers(f.text)) }));
    for (const file of files) {
      for (const h of file.handlers) {
        if (h.method === "GET" || isStripeWebhook(h) || !(WEBHOOK_PLACE.test(file.path) || WEBHOOK_PLACE.test(h.name))) continue;
        const own = ownCode(h);
        if (managesWebhooks(own)) continue;
        if (PAYMENT_WORDS.test(own) && CHANGES_DATA.test(own) && !CHECKS_SENDER.test(h.text + h.shared)) {
          out.push(finding({ check: 7, file: file.path, line: h.line, confidence: "likely", what: `${h.name} acts on payment messages without checking they came from the payment provider` }));
        }
      }
      // Not a page managing webhooks, whose list of events can name Stripe's (M7 code review); only that clear case is
      // left out, since an unsigned Stripe webhook must never be hidden by a sign-in check nearby (M7 security review).
      const webhooks = file.handlers.filter((h) => h.method !== "GET" && isStripeWebhook(h) && !STRIPE_VERIFIED.test(h.text) && !managesWebhooks(ownCode(h)));
      if (!webhooks.length) continue;
      // Worked out once per file: its own checking functions, and the imported names that are one.
      const here = checksByHand(file.text) ? checkers(file.text) : [];
      const imported = [...importSpecs(file.text)].filter(([name, spec]) => helpers.some((x) => x.names.has(name) && importNames(spec, x.path))).map(([name]) => name);
      for (const h of webhooks) {
        const own = ownCode(h);
        const verified = SIGNATURE_HEADER.test(h.text) && (checksByHand(own) || [...here, ...imported].some((name) => calls(own, name)));
        if (verified) continue;
        out.push(finding({ check: 7, file: file.path, line: h.line, confidence: "likely", what: `${h.name} acts on Stripe payments without checking Stripe's signature` }));
      }
    }
    return out;
  },
};
