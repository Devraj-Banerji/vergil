// Finds the pieces of server code that handle a request, for checks 5 to 8. Kept simple on purpose: each
// piece is read on its own, as text, without following calls into other files.
import { mask } from "./findings.mjs";
import { blankComments } from "./code.mjs";

/** Test files named for their kind: `verify.servertest.ts`, `eval.clienttest.ts`, `x.unittest.ts`, `button.stories.tsx`. */
const KIND_TEST = /\.(?:servertest|clienttest|unittest|e2etest|integrationtest|stories)\.[cm]?[jt]sx?$/i;

const CODE = /\.(m?[jt]sx?|c[jt]s)$/i;
const NEXT_ROUTE = /(^|\/)app\/(.*\/)?route\.[cm]?[jt]s$/;
const PAGES_API = /(^|\/)pages\/api\//;
/**
 * A Supabase Edge Function: supabase/functions/<name>/index.ts. Folders starting with "_" (like _shared) hold code
 * the functions share; they aren't functions themselves.
 */
const EDGE_FUNCTION = /(^|\/)supabase\/functions\/([^/_][^/]*)\/index\.[cm]?[jt]sx?$/;
/**
 * Where an Edge Function starts answering requests: Deno.serve(…), or serve(…) from Deno's standard library, at the
 * start of a line (also "const server = Deno.serve(…)"), so "we serve (fresh) bread" in a message isn't it.
 */
const EDGE_SERVE = /^[ \t]*(?:(?:export\s+default|(?:const|let|var)\s+[\w$]+\s*=)\s*)?(?:await\s+)?(?:Deno\.)?serve\s*\(/m;
/** An Express-style route (Express, Hono, Oak). Not "api.post(": in browser code that's usually a request being sent. */
const ROUTE = /^\s*(?:app|router|server|routes)\.(get|post|put|patch|delete|all|use)\s*\(\s*(?:["'`]([^"'`]*)["'`])?/;
/** A tRPC router file, and one entry of it: `explain: protectedProcedure` (the chain may go on on the next lines). */
const TRPC_ROUTER = /\b(?:createTRPCRouter|router|t\.router)\s*\(\s*\{/;
// The docs' own `name: t.procedure…` too (M7 code review).
const TRPC_ENTRY = /^\s*([A-Za-z_$][\w$]*)\s*:\s*((?:[A-Za-z_$][\w$]*\.)?[\w$]*[Pp]rocedure)\b/;
/** A base procedure whose name says the caller is signed in: protectedProcedure, authedProcedure, adminProcedure. */
const TRPC_SIGNED_IN = (base) => /^(?:[\w$]+\.)?(?:protected|authed|authenticated|private|admin)[A-Za-z]*Procedure$/i.test(base) && !/unauth|public/i.test(base);
/** Test files: they don't run for visitors, and they hold examples on purpose. */
export const TEST_FILE = /(^|\/)(test|tests|__tests__|e2e)\/|\.(test|spec|cy)\./;

/** The names in a piece of code. */
export const words = (s) => new Set(s.match(/[A-Za-z_$][\w$]*/g) ?? []);

// ---- What came from the browser (checks 6 and 9) ----

/** Values that come from the visitor's browser: the request body, query, address parts and form data. */
// Also Koa's `ctx.request.body`, `ctx.query`, `ctx.params` and Hono's `c.req.json()`, `c.req.query(`… (M7 audit: a Koa
// app's visitor input wasn't recognised). A request under any other name (`q.query`) isn't: a stated limit.
export const FROM_BROWSER =
  /\b(req\.body|req\.query|req\.params|request\.json\(\)|req\.json\(\)|(?:req|request)\.formData\(\)|formData\.get\(|searchParams\.get\(|ctx\.request\.(?:body|query)|ctx\.(?:query|params)\b|\bc\.req\.(?:json|query|param|formData|parseBody)\()/;
/** A lookup on the server: the database or Stripe. */
const SERVER_LOOKUP = /\.from\(|\.select\(|\bprisma\.|\bquery\(|getDoc\(|\.retrieve\(/;
/**
 * The parts of an expression that pick from a list don't carry the browser's value: in PRICES[size] or
 * products.find((p) => p.id === id) the price comes from the list. What matters is whose list it is.
 */
const withoutPicks = (expr) => expr.replace(/\[[^\]]*\]/g, "").replace(/\.(find|findLast|filter|some|every|includes)\((?:[^()]|\([^()]*\))*\)/g, "");

/** The names in a handler that hold values from the browser, and a test for an expression. */
export function browserValues(h) {
  const tainted = new Set();
  if (h.method === "ANY" && !h.edge) {
    // A server action's arguments come straight from the browser (their types are harmless extras).
    const m = /export\s+(?:default\s+)?(?:async\s+)?(?:function\s+[\w$]+\s*|const\s+[\w$]+\s*=\s*(?:async\s*)?)\(([^)]*)\)/.exec(h.text);
    for (const w of words(m?.[1] ?? "")) tainted.add(w);
  }
  const hasTaint = (expr) => {
    const e = withoutPicks(expr);
    return FROM_BROWSER.test(e) || [...words(e)].some((w) => tainted.has(w));
  };
  for (let pass = 0; pass < 3; pass++) {
    for (const m of h.text.matchAll(/\b(?:const|let|var)\s+(\{[^}]*\}|\[[^\]]*\]|[\w$]+)\s*=\s*([^;\n]+)/g)) {
      const [, target, expr] = m;
      if (!hasTaint(expr) || SERVER_LOOKUP.test(expr)) continue;
      // "{ items, price: p }" gives items and p
      const names = target.startsWith("{") ? target.slice(1, -1).split(",").map((p) => p.split(":").pop().split("=")[0].trim()) : [...words(target)];
      for (const n of names) if (n) tainted.add(n);
    }
    for (const m of h.text.matchAll(/\b([\w$.]+)\.(?:map|forEach|flatMap)\(\s*(?:async\s*)?\(?\s*(\{[^}]*\}|[\w$]+)/g)) {
      if (hasTaint(m[1])) for (const w of words(m[2])) tainted.add(w);
    }
    for (const m of h.text.matchAll(/\bfor\s*\(\s*(?:const|let|var)\s+(\{[^}]*\}|[\w$]+)\s+of\s+([\w$.]+)/g)) {
      if (hasTaint(m[2])) for (const w of words(m[1])) tainted.add(w);
    }
  }
  return { tainted, hasTaint };
}

/** The line in the file of a place (an index) in a handler's text. */
export const lineIn = (h, index) => h.start + h.text.slice(0, index).split("\n").length - 1;

/** The text of the call that starts at `open` (the index of its "("), up to its closing bracket. */
export function callText(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return text.slice(open, i + 1);
  }
  return text.slice(open);
}

// ---- Imports (checks 7 and 8 follow one step into a helper file) ----

/** "server/ai.js" and "lib/ai/index.ts" are both "ai"; an import of "./ai.js" or "@/lib/ai" is too. */
export const moduleName = (p) => {
  const parts = p.replace(/\.[cm]?[jt]sx?$/, "").split("/");
  return parts.at(-1) === "index" && parts.length > 1 ? parts.at(-2) : parts.at(-1);
};

/** The names a file imports, each with the module it comes from: Map(name -> module name). */
export function imports(text) {
  return new Map([...importSpecs(text)].map(([name, spec]) => [name, moduleName(spec)]));
}

/** The names a file imports, each with the exact text it imports from ("../_shared/stripe.ts", "@/lib/stripe"). */
export function importSpecs(text) {
  const map = new Map();
  const add = (names, spec) => {
    for (const n of names.match(/[A-Za-z_$][\w$]*/g) ?? []) if (n !== "as" && n !== "type") map.set(n, spec);
  };
  // From each `from "…"` back to its `import`, at most 1,500 characters back: each one is looked at once. A regex from
  // each `import` forward (`[^;]*?`) rescanned the rest of the file every time, so a planted file of 40,000 `import a`
  // lines took minutes (M7 security review of the fixes).
  for (const m of text.matchAll(/\bfrom\s*["']([^"'\n]{1,300})["']/g)) {
    const start = text.lastIndexOf("import", m.index);
    if (start < 0 || m.index - start > 1500 || /[\w$]/.test(text[start - 1] ?? "")) continue;
    const names = text.slice(start + 6, m.index);
    // Not another statement's `from "…"` on the way back (`export { b } from "b"` after an import, with no semicolons).
    if (!/^\s/.test(names) || names.includes(";") || /\bfrom\s*["']/.test(names)) continue;
    add(names, m[1]);
  }
  for (const m of text.matchAll(/\b(?:const|let|var)\s+([^=;\n]{1,300}?)\s*=\s*require\(\s*["']([^"'\n]{1,300})["']\s*\)/g)) add(m[1], m[2]);
  return map;
}

/**
 * Whether an import's text names this file: "../_shared/stripe.ts" names supabase/functions/_shared/stripe.ts, and
 * "@/lib/stripe" names lib/stripe/index.ts. The whole relative path must match, not only the file's last name.
 */
export function importNames(spec, path) {
  const tail = spec.replace(/^(?:\.{1,2}\/)+|^[@~]\//, "").replace(/\.[cm]?[jt]sx?$/, "");
  const file = path.replace(/\.[cm]?[jt]sx?$/, "");
  return [file, file.replace(/\/index$/, "")].some((f) => f === tail || f.endsWith(`/${tail}`));
}

/** Whether `text` calls the function `name`: name( but not obj.name(, someName( or its definition, function name(. */
export const calls = (text, name) => new RegExp(`(?<![\\w$.])(?<!\\bfunction\\s+)${name.replace(/\$/g, "\\$")}\\s*\\(`).test(text);

// ---- Functions written in a file (checks 5 and 7 follow a handler into a helper of the same file) ----

/**
 * The named functions in a file, each { name, start, end, body }: `function name(…) { … }` and
 * `const name = (…) => …`. start is where the declaration starts, end where its body ends.
 */
export function functions(text) {
  const out = [];
  const START = /\b(?:async\s+)?function\s+([\w$]+)\s*\(|\b(?:const|let)\s+([\w$]+)\s*=\s*(?:async\s*)?\(/g;
  for (const m of text.matchAll(START)) {
    const open = m.index + m[0].length - 1;
    const body = bodyAfter(text, open + callText(text, open).length, Boolean(m[2]));
    if (body) out.push({ name: m[1] ?? m[2], start: m.index, end: body.end, body: body.text });
  }
  return out;
}

/**
 * The body of a function whose parameters end just before `from`: skips a return type (`: Promise<{ user: User }>`),
 * then takes the {…} block, or for an arrow function without one, the rest of the line. Null when it isn't a
 * function (`const x = (a + b) * 2`).
 */
function bodyAfter(text, from, arrow) {
  let angle = 0;
  let typeBraces = 0;
  const end = Math.min(text.length, from + 400); // a return type is short
  for (let i = from; i < end; i++) {
    const c = text[i];
    if (c === "<") angle++;
    else if (c === ">" && text[i - 1] !== "=") angle--;
    else if (c === "{" && (angle > 0 || typeBraces > 0 || /:\s*$/.test(text.slice(from, i)))) typeBraces++;
    else if (c === "}" && typeBraces > 0) typeBraces--;
    else if (angle <= 0 && typeBraces === 0) {
      if (arrow && text.startsWith("=>", i)) {
        let j = i + 2;
        while (/\s/.test(text[j] ?? "")) j++;
        if (text[j] === "{") return block(text, j);
        const eol = text.indexOf("\n", j);
        return { text: text.slice(j, eol === -1 ? text.length : eol), end: eol === -1 ? text.length : eol };
      }
      if (!arrow && c === "{") return block(text, i);
      if (c === ";" || (arrow && c === "\n" && !/[:|&,<]\s*$/.test(text.slice(from, i)))) return null;
    }
  }
  return null;
}

/**
 * The {…} block that starts at `open`. Braces in quotes aren't told apart (an apostrophe in "Don't" would throw a
 * quote counter off far more often), so a "}" or "{" in a string can end a body early or, rarely, late.
 */
function block(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return { text: text.slice(open, i + 1), end: i + 1 };
  }
  return { text: text.slice(open), end: text.length };
}

/** Names of sign-in checks, called (`getUser()`) or passed as a step (`app.post("/x", requireUser, …)`). */
const NAMES =
  "getUser|getSession|getServerSession|currentUser|auth|requireUser|requireAuth|requireLogin|requireAdmin|requireSignin|isAuthenticated|ensureAuthenticated|ensureLoggedIn|authenticate|authenticated|verifyIdToken|verifyToken|verifyJwt|withAuth|getAuth|checkAuth|isLoggedIn|isAdmin|validateRequest|protect|protected";
export const SIGN_IN_CHECK = new RegExp(
  String.raw`\b(${NAMES})\s*\(|\b(${NAMES})\b(?=\s*[,)])|\bjwt\.verify\b|\breq\.user\b|\breq\.session\.(user|userId)\b|\bpassport\.authenticate\b`,
);

/** Stripe webhooks: they act on Stripe's events, and prove who sent them with Stripe's signature. */
const STRIPE_EVENT =
  /\b(checkout\.session\.(completed|async_payment_succeeded)|payment_intent\.succeeded|invoice\.(paid|payment_succeeded)|customer\.subscription\.(created|updated|deleted)|charge\.succeeded)\b/;
export const STRIPE_VERIFIED = /\bconstructEvent(Async)?\s*\(|\bevents\.retrieve\s*\(/;
// A webhook is Stripe's by its own name, by Stripe's events in its code, or by Stripe's webhook pieces (its signature
// header, its webhook secret, stripe.webhooks). Not because a HubSpot webhook imports stripe for something else (M7
// tuning; the code review: a Stripe webhook at /api/webhook that reads stripe-signature must still count).
// Stripe-only pieces, so a webhook passing Stripe.Event to a helper still counts (M7 security review).
const STRIPE_WEBHOOK_PIECES = /stripe-signature|STRIPE_WEBHOOK_SECRET|\bStripe\.Event\b|stripe\.(?:webhooks|events)\b/i;
export const isStripeWebhook = (h) => STRIPE_EVENT.test(h.text) || (/webhook/i.test(h.name) && (/stripe/i.test(h.name) || STRIPE_WEBHOOK_PIECES.test(h.text)));

/**
 * A route path as it may appear in the report: printable characters only, at most 80, and any long
 * random-looking part masked, since some apps put a token in a route ("/bot123456:AAH…").
 */
function safePath(p) {
  // Spaces become %20, as in a web address, so a route can't carry a sentence to Claude (M7 audit).
  const clean = p.replace(/[^\x20-\x7e]/g, "").replace(/ /g, "%20").slice(0, 80);
  return clean.replace(/[A-Za-z0-9:_-]{16,}/g, (part) => (/\d/.test(part) && /[A-Za-z]/.test(part) ? mask(part) : part));
}

/**
 * The project's server-side code files (not tests), with comments blanked, each with its request handlers.
 * Worked out once per project and shared by the checks.
 */
export function codeFiles(project) {
  if (!project.codeFiles) {
    project.codeFiles = project.files
      // Also `.servertest.ts` and its kin (M8 code review). Not check 1's whole TEST_PATH: a served route named
      // `pages/api/test-email.ts` or under `api/mock/` would vanish from every check (M8 security review).
      .filter((f) => CODE.test(f.path) && !TEST_FILE.test(f.path) && !KIND_TEST.test(f.path))
      .map((f) => {
        const text = blankComments(f.text ?? f.lines.join("\n"));
        return { path: f.path, text, handlers: handlers(f.path, text) };
      });
  }
  return project.codeFiles;
}

/**
 * The request handlers in one file, each { line, start, name, text, method, shared, covered }:
 * - line: where it is reported; start: the line its text starts on (the same, except for Edge Functions);
 * - method: "POST", "GET"… for routes; "ANY" for server actions, pages/api files and Supabase Edge Functions;
 * - shared: the text of the shared steps that run before it (Express `app.use(…)` for its path);
 * - covered: one of those shared steps checks who is signed in.
 */
export function handlers(path, text) {
  const lines = text.split("\n");
  const pieces = [];
  const piece = (start, end, name, method, shared = "") =>
    pieces.push({ line: start + 1, start: start + 1, name, method, shared, covered: SIGN_IN_CHECK.test(shared), text: lines.slice(start, end).join("\n") });

  if (NEXT_ROUTE.test(path) || /^\s*["']use server["']/.test(text)) {
    // Each exported function, up to the next export.
    const route = NEXT_ROUTE.test(path) ? `/${path.replace(/^(.*\/)?app\//, "").replace(/\/?route\.[cm]?[jt]s$/, "")}` : "";
    const starts = [];
    lines.forEach((l, i) => {
      const m = /^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function\s+(\w+)|const\s+(\w+))/.exec(l);
      if (m) starts.push({ i, fn: m[1] ?? m[2] });
    });
    starts.forEach(({ i, fn }, k) => {
      const end = starts[k + 1]?.i ?? lines.length;
      if (!route) piece(i, end, `the server action "${fn}"`, "ANY");
      else if (/^(GET|POST|PUT|PATCH|DELETE)$/.test(fn ?? "")) piece(i, end, `${fn} ${route}`, fn);
    });
    return pieces;
  }
  if (PAGES_API.test(path)) {
    piece(0, lines.length, `/${path.replace(/^(.*\/)?pages\//, "").replace(/(\/index)?\.[cm]?[jt]sx?$/, "")}`, "ANY");
    return pieces;
  }
  // A Supabase Edge Function answers every request with one function, so the whole file is one handler (helpers
  // written above the serve call count, as in a pages/api file), reported at the serve call. One that routes with
  // app.post(…) (Hono, Oak) is read route by route below. The folder name is the repo's, so it is cleaned.
  const edge = EDGE_FUNCTION.exec(path);
  const serve = edge && EDGE_SERVE.exec(text);
  // (A route needs its path written in quotes: app.delete() or routes.get(name) alone isn't one.)
  if (serve && !lines.some((l) => ROUTE.exec(l)?.[2] !== undefined)) {
    // edge: its exported functions are helpers, not server actions, so their arguments aren't the browser's.
    pieces.push({ line: text.slice(0, serve.index).split("\n").length, start: 1, edge: true, name: `the Edge Function "${safePath(edge[2])}"`, method: "ANY", shared: "", covered: false, text });
    return pieces;
  }
  // tRPC routers (M7 tuning: an AI feature in a tRPC procedure was invisible to the checks): each
  // `name: someProcedure…` entry of a router is a handler, up to the next entry. A mutation changes data ("POST"), a
  // query reads ("GET"). The procedure it's built on is its shared step: protectedProcedure or authedProcedure means
  // signed in, and a name like rateLimitedProcedure is read by the limit checks like any shared step.
  if (TRPC_ROUTER.test(text) && !lines.some((l) => ROUTE.exec(l)?.[2] !== undefined)) {
    const entries = [];
    lines.forEach((l, i) => {
      const m = TRPC_ENTRY.exec(l);
      if (m) entries.push({ i, name: m[1], base: m[2] });
    });
    entries.forEach(({ i, name, base }, k) => {
      // Up to the next entry; the last one only up to where the router closes (`})` at the start of a line), so a
      // helper written after the router isn't read as part of it (M7 code review).
      let end = entries[k + 1]?.i ?? lines.length;
      if (k === entries.length - 1) {
        const close = lines.findIndex((l, j) => j > i && /^\}\s*\)/.test(l));
        if (close > 0) end = close + 1;
      }
      const body = lines.slice(i, end).join("\n");
      const method = /\.mutation\s*\(/.test(body) ? "POST" : "GET";
      pieces.push({ line: i + 1, start: i + 1, name: `the tRPC procedure "${name}"`, method, shared: base, covered: TRPC_SIGNED_IN(base), text: body });
    });
    if (entries.length) return pieces;
  }
  // Express-style routes: from each route to the next one. Shared steps (app.use(…), which may run over
  // several lines) count for the routes after them: all routes, or only those under their path.
  const marks = [];
  lines.forEach((l, i) => {
    const m = ROUTE.exec(l);
    if (m) marks.push({ i, method: m[1], path: m[2] ?? "" });
  });
  const uses = [];
  marks.forEach((r, k) => {
    const end = marks[k + 1]?.i ?? lines.length;
    if (r.method === "use") {
      // Just the app.use(…) statement: up to the line where its brackets close.
      let depth = 0;
      let last = r.i;
      for (let j = r.i; j < end; j++) {
        for (const c of lines[j]) depth += c === "(" ? 1 : c === ")" ? -1 : 0;
        last = j;
        if (depth <= 0) break;
      }
      uses.push({ path: r.path, text: lines.slice(r.i, last + 1).join("\n") });
      return;
    }
    const applies = (p) => p === "" || r.path === p || r.path.startsWith(p.endsWith("/") ? p : `${p}/`);
    const shared = uses.filter((u) => applies(u.path)).map((u) => u.text).join("\n");
    piece(r.i, end, `${r.method.toUpperCase()} ${safePath(r.path)}`.trim(), r.method.toUpperCase(), shared);
  });
  return pieces;
}
