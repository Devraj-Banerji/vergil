// Check 5: server code changes data without checking who is signed in.
// Kept simple on purpose: it looks at each piece of server code that handles a request, on its own, without
// following calls into other files. If that piece saves, changes or deletes data and nothing in it (or in a
// shared sign-in step before it) checks the user, it asks the user to confirm. Some forms are meant to be
// open (contact, sign-up), so this check never says "sure". Payment webhooks are check 7's.
import { finding } from "../lib/findings.mjs";
import { codeFiles, SIGN_IN_CHECK, isStripeWebhook, calls, functions } from "../lib/routes.mjs";

/**
 * Saving, changing or deleting data: Supabase, Prisma, Drizzle, SQL, Firebase, MongoDB. The write must be in
 * the same call chain as the table (no ";" between), so Array.from() next to map.delete() isn't one.
 */
const WRITES = [
  /\.from\(\s*["'`][^"'`]+["'`]\s*\)[^;]{0,300}?\.(insert|update|upsert|delete)\(/, // Supabase
  /\bprisma\.\w+\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(/,
  /\b(db|tx)\.(insert|update|delete)\(/, // Drizzle
  /\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/i, // SQL
  /\b(addDoc|setDoc|updateDoc|deleteDoc)\(/, // Firebase (web)
  /\.(collection|doc)\([^;]{0,300}?\.(add|set|update|delete)\(/, // Firebase (server)
  /\.(insertOne|insertMany|updateOne|updateMany|deleteOne|deleteMany|findOneAndUpdate|findByIdAndUpdate|findByIdAndDelete)\(/, // MongoDB
];
const writesData = (t) => WRITES.some((re) => re.test(t));

/** Webhooks prove who sent them another way (check 7 for Stripe's). */
const isWebhook = (h) => /webhook/i.test(h.name) || /constructEvent/.test(h.text) || isStripeWebhook(h);

/**
 * The functions written in a file whose body checks who is signed in: `async function signedIn() { … getUser() … }`
 * or `const requireMember = async () => { … }`. A handler that calls one counts as checking (a "please confirm" false
 * alarm in the second safety-net round, 2026-11-17). Only this file; calls into other files aren't followed.
 */
const signInHelpers = (text) => new Set(functions(text).filter((f) => SIGN_IN_CHECK.test(f.body)).map((f) => f.name));
const callsOneOf = (text, names) => [...names].some((n) => calls(text, n));

export default {
  check: 5,
  id: "no-sign-in-check",
  title: "An action changes data without checking who is signed in",
  consequence: "Anyone, signed in or not, may be able to add, change or delete this data. If it's a form meant for everyone (like a contact form), it's fine.",
  run(project) {
    const out = [];
    for (const file of codeFiles(project)) {
      let helpers = null; // worked out only for a file with a handler that needs it
      for (const h of file.handlers) {
        if (h.method === "GET" || h.covered || isWebhook(h) || !writesData(h.text) || SIGN_IN_CHECK.test(h.text)) continue;
        helpers ??= signInHelpers(file.text);
        if (callsOneOf(h.text, helpers)) continue;
        out.push(finding({ check: 5, file: file.path, line: h.line, confidence: "confirm", what: `${h.name} changes data with no sign-in check` }));
      }
    }
    return out;
  },
};
