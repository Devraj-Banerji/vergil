// Check 8: an AI feature has no usage limit.
// A request handler that calls an AI service (OpenAI, Anthropic, Gemini, the AI SDK, Groq, Mistral…), with its
// library or with fetch to its address, directly or through a helper imported from a file that does, with no rate limiter or usage check in the
// handler, in a shared step before it, or in the Next.js middleware (or proxy) file. One step into a helper is
// followed, because AI calls usually live in a helper like ai.js; nothing deeper.
import { finding } from "../lib/findings.mjs";
import { codeFiles, imports, importSpecs, moduleName, callText } from "../lib/routes.mjs";

const AI_IMPORT =
  /\bfrom\s+["'](openai|@anthropic-ai\/sdk|@google\/generative-ai|@google\/genai|ai|@ai-sdk\/[\w-]+|groq-sdk|@mistralai\/mistralai|cohere-ai|replicate)["']|\brequire\(\s*["'](openai|@anthropic-ai\/sdk|@google\/generative-ai|groq-sdk)["']\s*\)/;
const AI_CALL =
  /\b(completions\.create|responses\.create|messages\.create|messages\.stream|generateContent(Stream)?|generateText|streamText|generateObject|streamObject|embeddings\.create|images\.generate)\s*\(/;
/**
 * The addresses of AI services, at the start of a web address: OpenAI (and Azure's), Anthropic, Google (Gemini,
 * Vertex), Groq, Mistral, Cohere, Replicate, OpenRouter, Together, DeepSeek, xAI, Perplexity, Fireworks, Hugging Face.
 * Edge Functions and apps without the AI library call these with fetch: the safety-net round's miss, 2026-11-17.
 */
const AI_ADDRESS =
  /^\s*([`"'])https:\/\/(?:api\.openai\.com|(?:[\w-]+|\$\{[^}`]*\})\.openai\.azure\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|(?:[\w-]+-)?aiplatform\.googleapis\.com|api\.groq\.com|api\.mistral\.ai|api\.cohere\.(?:ai|com)|api\.replicate\.com|openrouter\.ai|api\.together\.(?:xyz|ai)|api\.deepseek\.com|api\.x\.ai|api\.perplexity\.ai|api\.fireworks\.ai|api-inference\.huggingface\.co|router\.huggingface\.co)(?=[/`"'?:$])([^`"'\n]*)/;
/** Addresses that cost nothing: listing the models, and OpenAI's free moderation check. */
const FREE_PATH = /\/models\/?$|\/moderations\b/;
/** Whether `text` starts with an AI service's address that costs money. Only the first 400 characters are read. */
const aiAddress = (text) => {
  const m = AI_ADDRESS.exec(text.slice(0, 400));
  return Boolean(m) && !FREE_PATH.test(m[2].replace(/[?#].*$/, ""));
};
/** What a value starts with: an address, a name in a template (`${BASE}/chat`), or a name. */
const STARTS_WITH_NAME = /^\s*(?:`\$\{\s*([\w$]+)\s*\}|([\w$]+)\s*(?=[,)+;\n`?|]|$))/;

/**
 * The names a file gives an AI address: `const OPENAI_URL = "https://api.openai.com/…"`, one built from such a name
 * (`const url = \`${BASE}/chat\``), or one with a settings fallback (`Deno.env.get("AI_URL") ?? "https://…"`).
 * Worked out once per file.
 */
function aiNames(file) {
  const names = new Set();
  const sets = [...file.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*([^;\n]{1,400})/g)].map((m) => ({ name: m[1], value: m[2] }));
  for (let pass = 0, grew = true; grew && pass < 3; pass++) {
    grew = false;
    for (const { name, value } of sets) {
      if (names.has(name)) continue;
      const first = STARTS_WITH_NAME.exec(value);
      const fallback = /(?:\?\?|\|\|)\s*([`"'].*)$/.exec(value);
      if (aiAddress(value) || (fallback && aiAddress(fallback[1])) || (first && names.has(first[1] ?? first[2]))) {
        names.add(name);
        grew = true;
      }
    }
  }
  return names;
}

/**
 * Where `code` (a handler, or a whole helper file) first calls an AI service with fetch, or -1: the address written in
 * the call, or one of `named`, the file's names for one. Vergil itself never calls fetch: it only reads the project's code.
 */
function aiFetchAt(code, named) {
  for (const m of code.matchAll(/(?<![\w$.])fetch\s*\(/g)) {
    const arg = code.slice(m.index + m[0].length, m.index + m[0].length + 400);
    const first = STARTS_WITH_NAME.exec(arg);
    if (aiAddress(arg) || (first && named.has(first[1] ?? first[2]))) return m.index;
  }
  return -1;
}
/** Where a handler first calls the AI: the AI library, fetch to an AI service, or one of `helperNames` (Infinity if unseen). */
function firstAICall(code, named, helperNames) {
  const at = [AI_CALL.exec(code)?.index ?? -1, aiFetchAt(code, named)];
  for (const name of helperNames) at.push(code.search(new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}\\s*[.(]`)));
  const seen = at.filter((i) => i >= 0);
  return seen.length ? Math.min(...seen) : Infinity;
}
const PLAIN_LIMIT =
  /\b(rate[-_]?limit\w*|ratelimit\w*|limiter\w*|slowDown|throttle\w*|quota\w*|usageLimit|checkUsage|checkCredits|deductCredits|creditsLeft|remainingCredits)\b/i;
// A limiter may have a name in front, as a new word (describeRatelimit, AIRatelimit, aiLimiter, check_ai_quota: a
// false alarm in the safety-net round, 2026-11-17), when it is used: called, or a method of it called. Not a setting
// such as retryOnRateLimit (that only handles the AI provider's own limit), and not "delimiter".
const NAMED_LIMIT = /\b[\w$]*[A-Za-z0-9$](?:Rate[Ll]imit(?:er)?|Limiter|Quota)\s*(?:\.\s*[\w$]+\s*)?\(/;
const SNAKE_LIMIT = /\b[\w$]+_(?:rate_?limit(?:er)?|limiter|quota)\s*(?:\.\s*[\w$]+\s*)?\(/i;
/**
 * A limiter written by hand, known by what it does rather than its name: an `if` that turns the visitor away with 429,
 * "too many requests" (`if (overLimit(ip)) return json({…}, 429)`, `if (count > 10) return res.status(429)…`). Haiku
 * wrote two of these in the third safety-net round, and check 8 kept flagging the fixed file (2026-11-18). Only the
 * statement the `if` runs counts, and only a gate before the AI call (after it, the call is already paid for). Not when
 * the condition is about an answer or an error (`if (r.status === 429)`, `if (!aiRes.ok)`, `if (err.code === …)`):
 * that passes on another service's own limit, which doesn't stop a stranger. Except an answer kept from a call named
 * for a limit (`const { error } = await checkLimit(ip); if (error) return …429`: M7 code review).
 */
const ABOUT_A_REPLY =
  /\.\s*(?:status(?:Code|Text)?|code)\b|(?<![\w$.])(?:status(?:Code)?|err|error|exception)(?![\w$])|(?<![\w$.])429(?![\w$])|[\w$]*(?:res|resp|response|reply|answer)\s*\??\.\s*ok\b|(?<![\w$.])r\s*\??\.\s*ok\b/i;
/**
 * Whether the statement an `if` runs turns the visitor away: it returns, throws or sends a status, first thing or
 * anywhere in its `{ … }` block (a log line may come first: M7 code review).
 */
const turnsAway = (branch) =>
  /^\s*\{/.test(branch) ? /\breturn\b|\bthrow\b|\.(?:status|sendStatus|writeHead)\s*\(/.test(branch) : /^\s*(?:return\b|throw\b|[\w$]+\.(?:status|sendStatus|writeHead)\s*\()/.test(branch);
const tooMany = (branch) => turnsAway(branch) && /(?<![\w$.])429(?![\w$])/.test(branch);
const escapeName = (n) => n.replace(/\$/g, "\\$");
/**
 * The code with its import lines blanked (kept the same length): where helpers come from says nothing about what it
 * does. CommonJS too: a line that binds `rateLimit` from express-rate-limit with require names a limiter without using it.
 */
// One pass over the lines, each import statement at most IMPORT_LINES long: a regex that looked for the end of the
// statement rescanned the rest of the file from every `import`, and a planted 40,000-line middleware.ts made one edit's
// check take 77 s, past the hook's 10 s (M7 security review of the fixes).
const IMPORT_LINES = 50;
const IMPORT_START = /^[ \t]*import\b|^[ \t]*(?:const|let|var)\s[^=\n;]*=\s*require\s*\(/;
const IMPORT_END = /\bfrom\s*["'][^"'\n]*["']|^[ \t]*import\s*["']|\brequire\s*\(\s*["'][^"'\n]*["']\s*\)|;/;
function withoutImports(text) {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (!IMPORT_START.test(lines[i])) continue;
    let j = i;
    while (j < lines.length && j - i < IMPORT_LINES && !IMPORT_END.test(lines[j])) j++;
    if (j >= lines.length || j - i >= IMPORT_LINES) continue; // not a finished import statement
    for (let k = i; k <= j; k++) lines[k] = " ".repeat(lines[k].length);
    i = j;
  }
  return lines.join("\n").replace(/\brequire\s*\(\s*["'][^"'\n]*["']\s*\)/g, (m) => " ".repeat(m.length));
}
/** The statement that starts at `from`: a `{ … }` block, or up to a `;` or the end of the line outside brackets. */
function firstStatement(text, from, most = 400) {
  const end = Math.min(text.length, from + most);
  let i = from;
  while (i < end && /\s/.test(text[i])) i++;
  const block = text[i] === "{";
  for (let depth = 0; i < end; i++) {
    const c = text[i];
    if (c === "(" || c === "{" || c === "[") depth++;
    else if (c === ")" || c === "}" || c === "]") {
      depth--;
      if (block && depth === 0) return text.slice(from, i + 1);
      if (depth < 0) return text.slice(from, i);
    } else if (!block && depth === 0 && (c === ";" || c === "\n")) return text.slice(from, i);
  }
  return text.slice(from, end);
}
/** Each `if (…)` in `text`: where it starts, its condition, and the statement it runs. Shared by the 429 and admin gates. */
function* ifGates(text) {
  for (const m of text.matchAll(/\bif\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const condition = callText(text, open);
    yield { at: m.index, condition, branch: firstStatement(text, open + condition.length) };
  }
}
/** The names `text` keeps a limit-named call's answer in: `const { error } = await checkLimit(ip)`, `const r = rateLimit(…)`. */
function limitAnswers(text) {
  const out = new Set();
  for (const m of text.matchAll(/(?:const|let|var)\s+(\{[^{}]*\}|[\w$]+)\s*=\s*(?:await\s+)?([\w$.]+)\s*\(/g)) {
    if (!/limit|throttl|quota/i.test(m[2]) || /delimit/i.test(m[2])) continue;
    for (const part of m[1].replace(/[{}]/g, "").split(",")) {
      const name = part.split(":").pop().split("=")[0].trim();
      if (/^[\w$]+$/.test(name)) out.add(name);
    }
  }
  return out;
}
/**
 * Whether `gates` (ifGates of `text`) turn visitors away with 429 before position `before` (where the AI is first
 * called). A condition about an answer or an error counts only when that answer came from a limit-named call.
 */
function tooManyGate(text, gates, before = Infinity) {
  const kept = limitAnswers(text);
  const fromLimit = kept.size ? new RegExp(`(?<![\\w$.])(?:${[...kept].map(escapeName).join("|")})(?![\\w$])`) : null;
  return gates.some((g) => g.at < before && (!ABOUT_A_REPLY.test(g.condition) || fromLimit?.test(g.condition)) && tooMany(g.branch));
}
/**
 * Limiters imported from a file named for them (`import { poseIpHourly } from "@/lib/ratelimit"`): a false finding in the
 * fourth safety-net round, 2026-11-18, where the names alone say nothing. Matched on the whole import path
 * ("~/utils/ratelimit.server", "@/lib/aiRateLimit", "@/lib/rate-limit/upstash", "@upstash/ratelimit"). Only when the
 * route calls one of its methods (`.limit(`, `.check(`…) before the AI call, and an `if` before the AI call turns the
 * visitor away on that call's own answer (`const { success } = await aiHourly.limit(ip); if (!success) return …`, or
 * the call inside the `if`). Calling a helper such as getClientIp from that file, ignoring the answer, or an unrelated
 * `if (!parsed.success)` limits nothing (code reviews, 2026-11-18 and M7).
 */
const LIMIT_PATH = /rate[-_]?limit|(?<!de)limiter|throttl|quota/i;
/** The names `text` imports from a limits file. */
const limiterImports = (text) => [...importSpecs(text)].filter(([, spec]) => LIMIT_PATH.test(spec)).map(([name]) => name);
/** Whether `text` calls a method of one of `names` before `before` and turns the visitor away on its answer. */
function importedLimiter(text, gates, names, before = Infinity) {
  if (!names.length) return false;
  const alt = names.map(escapeName).join("|");
  const answers = new Set();
  let called = false;
  for (const m of text.matchAll(new RegExp(`(?<![\\w$.])(?:${alt})\\s*\\.\\s*(?:limit|check|consume|take|hit|increment|get)\\s*\\(`, "g"))) {
    if (m.index >= before) continue;
    called = true;
    // Where the answer is kept: `const { success } = await x.limit(…)`, `const { success: ok } = …`, `const r = …`.
    const kept = /(?:const|let|var)\s+(\{[^{}]*\}|[\w$]+)\s*=\s*(?:await\s+)?$/.exec(text.slice(Math.max(0, m.index - 200), m.index));
    for (const part of kept ? kept[1].replace(/[{}]/g, "").split(",") : []) {
      const name = part.split(":").pop().split("=")[0].trim();
      if (/^[\w$]+$/.test(name)) answers.add(name);
    }
  }
  if (!called) return false;
  const uses = new RegExp(`(?<![\\w$.])(?:${[alt, ...[...answers].map(escapeName)].join("|")})(?![\\w$])`);
  return gates.some((g) => g.at < before && uses.test(g.condition) && turnsAway(g.branch));
}
/** Whether code limits how often it can be used, by a limiter's name. Import lines don't count (M7 code review). */
const hasLimit = (text) => {
  const code = withoutImports(text);
  return PLAIN_LIMIT.test(code) || NAMED_LIMIT.test(code) || SNAKE_LIMIT.test(code);
};
/**
 * Code only the app's admins can reach, so strangers can't run up the bill there (an admin-only AI summary was a
 * false alarm in the second safety-net round, 2026-11-17). Only a gate counts: a step that stops on its own
 * (requireAdmin(…), assertAdmin(…)), or an `if` that turns away whoever isn't an admin (`if (!isAdmin(user)) return …`,
 * `if (user?.app_metadata?.role !== "admin") return …`). Calling isAdmin() for something else, or getAdminClient()
 * (a database client, not a check), doesn't count, and nor does its definition. A role counts only from app_metadata,
 * which only the server can change: user_metadata, or a role the browser sends, is the user's to set (security
 * review, 2026-11-17). A route any signed-in member can use still counts as open.
 */
const ADMIN_STEP = /(?<![\w$.])(?<!\bfunction\s+)(?:requireAdmin|assertAdmin|ensureAdmin)\w*\s*\(/;
const NOT_ADMIN = /!\s*\(?\s*(?:await\s+)?(?:isAdmin|getAdminUser|getAdminSession)\w*\s*\(|\bapp_metadata\??\.role\s*!==?\s*["'`]admin["'`]/;
const TURNED_AWAY = /^\s*\{?\s*(?:return\b|throw\b|notFound\s*\(|redirect\s*\(|unauthorized\s*\(|forbidden\s*\()/;
function adminOnly(text, gates) {
  if (ADMIN_STEP.test(text)) return true;
  return gates.some((g) => NOT_ADMIN.test(g.condition) && TURNED_AWAY.test(g.branch));
}
/** Next.js runs this file before requests: middleware.ts, or proxy.ts from Next.js 16, at the top. */
const NEXT_MIDDLEWARE = /^(src\/)?(middleware|proxy)\.[cm]?[jt]s$/;
/** A Next.js route handler or API route: the only code Next.js middleware runs before (not Edge Functions or Express). */
const NEXT_ROUTE = /^(?:src\/)?(?:app|pages)\//;
/** The paths written in some code ("/api/chat", "/api/:path*"), cut where a pattern starts. */
const pathsIn = (text) => [...text.matchAll(/["'`](\/[^"'`\s]*)["'`]/g)].map((m) => m[1].split(/[:*([]/)[0]);
const under = (route, prefix) => prefix === "/" || route === prefix.replace(/\/$/, "") || route.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);
/**
 * Whether the Next.js middleware limits the route at `route` (its URL path). Its `matcher` must include the route (a
 * negative pattern like "/((?!api|_next).*)" leaves out what it names), and then either a 429 gate, or a limiter's
 * answer acted on, whose condition names no path or names one the route is under, or a limiter used where the file
 * compares no paths at all. A login-only throttle doesn't cover the AI routes (M7 code review).
 */
const MAX_MW_GATES = 500;
function middlewareCheck(mw) {
  // Worked out once per middleware file; only the per-route tests run for each AI route (M7 code review).
  const text = withoutImports(mw.text);
  const matcher = /\bmatcher\s*:\s*(\[[^\]]*\]|["'`][^"'`]*["'`])/.exec(text)?.[1];
  const left = matcher ? [...matcher.matchAll(/\(\?!([^)]*)\)/g)].flatMap((m) => m[1].split("|").map((s) => s.replace(/^\\?\/?/, "").replace(/\\/g, ""))) : [];
  const listed = matcher && !matcher.includes("(?!") ? pathsIn(matcher) : [];
  // At most MAX_MW_GATES gates: each is compared with every other one to find the ones around it.
  const all = [...ifGates(text)].slice(0, MAX_MW_GATES).map((g) => {
    // Where the statement an `if` runs ends, to know which gates sit inside it (a throttle inside `if (login) { … }`).
    const from = g.at + 2 + text.slice(g.at + 2).indexOf("(") + g.condition.length;
    return { ...g, paths: pathsIn(g.condition), from, to: from + firstStatement(text, from, 20000).length };
  });
  const names = limiterImports(mw.text);
  const comparesPaths = /\bpathname\b|\bnextUrl\b|\.url\b/.test(text);
  const named = hasLimit(text);
  return (route) => {
    // A negative pattern ("/((?!api|_next).*)") leaves out what it names, one segment or several ("api/chat").
    if (left.some((s) => s && route.slice(1).startsWith(s))) return false;
    if (listed.length && !listed.some((p) => under(route, p))) return false;
    const fits = (g) => !g.paths.length || g.paths.some((p) => under(route, p));
    // A gate counts when its own condition, and that of every `if` around it, names no path or one the route is under.
    const gates = all.filter((g) => fits(g) && all.every((o) => o === g || !(o.from <= g.at && g.at < o.to) || fits(o)));
    if (tooManyGate(text, gates) || importedLimiter(text, gates, names)) return true;
    return named && !comparesPaths;
  };
}
/**
 * The URL path of a Next.js handler, from its name ("POST /api/chat" in app/, "/api/chat" in pages/), or null. Route
 * groups and parallel-route slots are folders that aren't in the URL: app/(chat)/api/chat is /api/chat (M7 code review).
 */
const routePath = (h) => {
  const path = /^(?:[A-Z]+ )?(\/\S*)/.exec(h.name)?.[1];
  return path ? "/" + path.split("/").filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith("@")).join("/") : null;
};

export default {
  check: 8,
  id: "ai-no-limit",
  title: "An AI feature has no usage limit",
  consequence: "Anyone can use this feature over and over, and you pay the AI provider for every use.",
  run(project) {
    const files = codeFiles(project);
    // What files that use an AI service share, by module name: functions (suggestRecipe) when the file calls
    // the AI, and clients (export const anthropic = new Anthropic()). Not constants such as prompts.
    const helpers = new Map(); // module name -> Set of names
    const named = new Map(files.map((f) => [f.path, /\bfetch\s*\(/.test(f.text) ? aiNames(f.text) : new Set()])); // file -> its names for AI addresses
    for (const f of files) {
      const viaFetch = aiFetchAt(f.text, named.get(f.path)) >= 0;
      if (!AI_IMPORT.test(f.text) && !viaFetch) continue;
      const names = new Set();
      if (AI_CALL.test(f.text) || viaFetch) {
        for (const m of f.text.matchAll(/\bexport\s+(?:default\s+)?(?:async\s+)?function\s+([\w$]+)/g)) names.add(m[1]);
        for (const m of f.text.matchAll(/\bexport\s+const\s+([\w$]+)\s*=\s*(?:async\s*)?(?:\([^)]*\)\s*=>|function\b)/g)) names.add(m[1]);
      }
      for (const m of f.text.matchAll(/\bexport\s+(?:const|let)\s+([\w$]+)\s*=\s*(?:new\s+[\w$.]+|create[\w$]*)\s*\(/g)) names.add(m[1]);
      const mod = moduleName(f.path);
      helpers.set(mod, new Set([...(helpers.get(mod) ?? []), ...names]));
    }
    // Worked out only when an AI route needs it, once.
    let checks = null;
    const middleware = () => (checks ??= files.filter((f) => NEXT_MIDDLEWARE.test(f.path)).map(middlewareCheck));

    const out = [];
    for (const file of files) {
      const imported = imports(file.text);
      const helperNames = (h) =>
        [...imported]
          .filter(([name, mod]) => helpers.get(mod)?.has(name) && (h.text.includes(`${name}(`) || (h.text.includes(`${name}.`) && AI_CALL.test(h.text))))
          .map(([name]) => name);
      const limiters = limiterImports(file.text);
      const nextRoute = NEXT_ROUTE.test(file.path);
      for (const h of file.handlers) {
        const direct = (AI_IMPORT.test(file.text) && AI_CALL.test(h.text)) || aiFetchAt(h.text, named.get(file.path)) >= 0;
        const used = helperNames(h);
        if (!direct && !used.length) continue;
        // Built once per handler: the gates of its own code (before the first AI call) and of its shared steps.
        const before = firstAICall(h.text, named.get(file.path), used);
        const gates = [...ifGates(h.text)];
        const sharedGates = h.shared ? [...ifGates(h.shared)] : [];
        const route = !h.edge && nextRoute ? routePath(h) : null;
        if (hasLimit(h.text) || hasLimit(h.shared) || adminOnly(h.text, gates) || adminOnly(h.shared, sharedGates)) continue;
        if (importedLimiter(h.text, gates, limiters, before) || importedLimiter(h.shared, sharedGates, limiters)) continue;
        if (tooManyGate(h.shared ?? "", sharedGates) || tooManyGate(h.text, gates, before)) continue;
        if (route && middleware().some((limits) => limits(route))) continue;
        out.push(finding({ check: 8, file: file.path, line: h.line, confidence: "likely", what: `${h.name} calls an AI service with no usage limit` }));
      }
    }
    return out;
  },
};
