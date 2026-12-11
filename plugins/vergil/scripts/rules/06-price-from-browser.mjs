// Check 6: checkout trusts a price sent by the browser.
// In each request handler that creates a Stripe payment (a checkout session or a payment intent), it follows
// the values that came from the browser (the request body, form data, the query, a server action's
// arguments) through simple assignments and loops. If the amount charged is built from one of them, a
// visitor can choose what they pay. Values looked up on the server (a database, Stripe, a fixed price list)
// are fine, and so is a Stripe price id.
import { finding } from "../lib/findings.mjs";
import { codeFiles, browserValues, callText, lineIn } from "../lib/routes.mjs";

const STRIPE_PAYMENT = /\b(checkout\.sessions\.create|paymentIntents\.create)\s*\(/g;

/**
 * An amount the payer is meant to choose: a tip, a donation, a gratuity, named as such (tipAmount, tip_cents,
 * donation). A tip from the browser was a false alarm in the safety-net round (2026-11-17). Whole words only, so
 * "multiplier" or "stipend" still count as prices.
 */
const BY_DESIGN = new Set(["tip", "tips", "tipped", "donation", "donations", "gratuity", "gratuities"]);
/** Words that can sit next to "tip" in a name that still means just the tip: tipAmount, tip_cents, customTip. */
const NEUTRAL = new Set(["amount", "amt", "cents", "pence", "value", "custom", "optional", "extra", "chosen", "selected", "in"]);
/** A name that means only a tip (not totalWithTip, which holds the price too: security review, 2026-11-17). */
const chosenByDesign = (name) => {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  return words.some((w) => BY_DESIGN.has(w)) && words.every((w) => BY_DESIGN.has(w) || NEUTRAL.has(w));
};
/**
 * The expression with each tip-only name taken out, so `price + tip` still counts the price. A tip-named variable
 * that was given a browser price (`const tipAmount = price + tip`) isn't taken out.
 */
const withoutChosen = (expr, handler, hasTaint) =>
  expr.replace(/[A-Za-z_$][\w$]*/g, (name) => {
    if (!chosenByDesign(name)) return name;
    const set = new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}\\s*=(?!=)\\s*([^;\\n,}]+)`, "g"); // not past a "}" or ",": `{ tipAmount = 0 } = …` is a default
    const fromPrice = [...handler.matchAll(set)].some((m) => hasTaint(withoutChosen(m[1], "", hasTaint)));
    return fromPrice ? name : "0";
  });
export default {
  check: 6,
  id: "price-from-browser",
  title: "Checkout trusts a price sent by the browser",
  consequence: "A visitor can change the price before paying, and pay whatever they like.",
  run(project) {
    const out = [];
    for (const file of codeFiles(project)) {
      for (const h of file.handlers) {
        const calls = [...h.text.matchAll(STRIPE_PAYMENT)];
        if (!calls.length) continue;
        const { tainted, hasTaint } = browserValues(h);
        const lineOf = (index) => lineIn(h, index);
        // Where an amount can be: Stripe's own name "unit_amount" anywhere in the handler (line items are
        // often built before the call), and "amount" inside the Stripe call itself.
        const places = [...h.text.matchAll(/\bunit_amount\s*:\s*([^,\n}]+)/g)].map((m) => ({ at: m.index, expr: m[1] }));
        for (const c of calls) {
          const open = c.index + c[0].length - 1;
          const call = callText(h.text, open);
          for (const m of call.matchAll(/\bamount\s*:\s*([^,\n}]+)/g)) places.push({ at: open + m.index, expr: m[1] });
          const bare = /[{,]\s*(amount)\s*[,}]/.exec(call); // { amount } passed straight through
          if (bare && tainted.has("amount")) places.push({ at: open + bare.index + bare[0].indexOf("amount"), expr: "amount" });
        }
        const hit = places.sort((a, b) => a.at - b.at).find((p) => hasTaint(withoutChosen(p.expr, h.text, hasTaint)));
        if (hit) out.push(finding({ check: 6, file: file.path, line: lineOf(hit.at), confidence: "likely", what: "the amount charged comes from what the browser sent" }));
      }
    }
    return out;
  },
};
