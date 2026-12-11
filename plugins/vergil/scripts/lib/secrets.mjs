// What a secret key looks like, shared by checks 1, 2 and 3.
// Patterns adapted from an earlier web app by the same author, tuned so a check, unlike a
// redactor, avoids false alarms: placeholders, public keys and keys read from settings are left alone.
import { mask } from "./findings.mjs";

/** Keys with a provider's own format. They are never meant to be in code, so these findings are "sure". */
const PROVIDER_KEYS = [
  { what: "Stripe secret key", re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { what: "Stripe webhook secret", re: /\bwhsec_[A-Za-z0-9]{24,}/g },
  { what: "Supabase secret key (full access to your database)", re: /\bsb_secret_[A-Za-z0-9_-]{16,}/g },
  { what: "Anthropic API key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  // New OpenAI keys have a kind after "sk-"; old ones are 32+ letters and digits with no dashes, which
  // keeps CSS names like "sk-three-bounce-child-123" out.
  { what: "OpenAI API key", re: /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}/g },
  { what: "OpenAI API key", re: /\bsk-[A-Za-z0-9]{32,}\b/g },
  { what: "AWS access key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, plain: true },
  { what: "GitHub token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/g },
  { what: "GitHub token", re: /\bgithub_pat_[A-Za-z0-9_]{22,}/g },
  { what: "Slack token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { what: "npm token", re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { what: "SendGrid API key", re: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g },
  { what: "Groq API key", re: /\bgsk_[A-Za-z0-9]{40,}/g },
  { what: "Hugging Face token", re: /\bhf_[A-Za-z0-9]{30,}/g },
  { what: "Replicate API token", re: /\br8_[A-Za-z0-9]{30,}/g },
];

/** Keys made to be public: Stripe and Supabase publishable keys. */
const PUBLIC_KEYS = [/\bpk_(?:live|test)_[A-Za-z0-9]{16,}/g, /\bsb_publishable_[A-Za-z0-9_-]{16,}/g];

/** Google keys (AIza…) are public in a Firebase web config, by design; elsewhere they may be secret. */
const GOOGLE_KEY = /\bAIza[0-9A-Za-z_-]{35}/g;
/** Words found only in a Firebase web config, looked for in the lines around the key. */
const FIREBASE_WEB_CONFIG = /\b(authDomain|messagingSenderId|storageBucket)\b|firebaseapp\.com/;
/** How many lines either side of a Google key are searched for a Firebase web config. */
export const CONTEXT_LINES = 10;

/** JSON Web Tokens. Supabase's keys are JWTs: "anon" is public by design, "service_role" is full access. */
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;

/**
 * A web address with a password in it: postgres://user:password@host…
 * The password runs to the LAST "@" (as URL parsers read it) and the host can't hold one, so a password
 * with "@" in it is masked whole instead of spilling into the host part.
 */
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]*):\/\/([^\s:@/'"`]+):([^\s/'"`]+)@([^\s/:@'"`?#]+)/gi;
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[?::1\]?|host\.docker\.internal)$/i;

const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY( BLOCK)?-----/;
/**
 * A private key header with a stand-in for a body on the same line: "-----BEGIN PRIVATE KEY-----\ntest\n-----END…", or
 * "\n...\n" in an example. A real key's body is hundreds of characters (M7 tuning: test files and .env.example).
 */
/**
 * Hosts reserved for examples and tests by internet standard (RFC 2606, RFC 6761): example.com and its names, and
 * every name under .example, .test and .invalid. Nothing real can be there (M7 tuning: LibreChat's tests).
 */
export const EXAMPLE_HOST = /(?:^|\.)(?:example(?:\.(?:com|net|org|edu))?|test|invalid|localhost)$/i;
function stubKey(line, next) {
  const m = /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----([\s\S]*?)-----END/.exec(line);
  if (m) return m[1].replace(/\\[nr]|\s/g, "").length < 64;
  const after = line.slice(line.search(/PRIVATE KEY(?: BLOCK)?-----/) + 1).replace(/^[^-]*-----/, "");
  // Text right after the header that isn't base64 ("...", "vertex-test-key") is a stand-in; joined strings, quotes,
  // commas, brackets, "+" and escaped line breaks ("-----BEGIN … KEY-----\n" +) are not.
  const rest = after.replace(/\\[nr]|["'`;,+()\[\]{}\s\\]/g, "");
  // The body is looked for with only the joins taken out (escaped line breaks, quotes and "+" between strings), not
  // every space: prose after a quoted header ("the `-----BEGIN … KEY-----` header and 3 more, and two print yes or
  // no…") ran together into 40 letters and read as a key body (M9: Vergil flagged its own report).
  const joined = after.replace(/\\[nr]/g, "").replace(/["'`]\s*\+\s*["'`]/g, "").replace(/^[\s"'`;,+()\[\]{}\\]+/, "");
  if (rest) return !RUN_OF_BASE64.test(joined);
  // The header alone: the key's body is on one of the next lines, after blank lines and PEM headers (Proc-Type,
  // Version…). The first other line is base64 for a key, something else for a stand-in ("test", code).
  if (next === undefined) return false;
  for (const l of String(next).split("\n")) {
    if (!l.replace(/\\[nr]|["'`;,+\s]/g, "") || /^\s*["'`]?\s*(?:Proc-Type|DEK-Info|Version|Comment|Hash|Charset|MessageID)\s*:/.test(l)) continue;
    return !RUN_OF_BASE64.test(l);
  }
  return false;
}
const RUN_OF_BASE64 = /[A-Za-z0-9+/]{40,}={0,2}/;

/** Words that make a name secret: dbPassword, DB_PASSWORD, api-key, clientSecret… */
const SECRET_WORD = "(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|auth[_-]?key)";
const SECRET_WORD_RE = new RegExp(SECRET_WORD, "i");
/** A secret-named value in quotes, assigned or compared: password = "…", apiKey: '…', pwd === "…". */
const NAMED_QUOTED = new RegExp(
  `([A-Za-z0-9_$.-]*${SECRET_WORD}[A-Za-z0-9_$.-]*)["']?\\s*(?:===?|!==?|:|=)\\s*(["'\`])([^"'\`\\r\\n]{8,300})\\2`,
  "gi",
);
/** A secret-named value without quotes, the way settings files write it (whole line). */
const NAMED_BARE = new RegExp(
  `^\\s*(?:export\\s+)?([A-Za-z0-9_.-]*${SECRET_WORD}[A-Za-z0-9_.-]*)\\s*[:=]\\s*(?!["'])([^\\s;,()#]{6,300})\\s*(?:#.*)?$`,
  "i",
);
/** Generic patterns only look this far into a line, which keeps them fast on odd input. */
const NAMED_MAX_LINE = 1000;
/** Settings files, where the bare form is used. */
const CONFIG_FILE = /(\.(ya?ml|ini|toml|properties|cfg|conf)$|(^|\/)\.npmrc$|(^|\/)\.env(\.[^/]*)?$)/i;

/** Names that hold labels, field names or settings about a secret, not a secret. */
const NOT_SECRET_NAME =
  /(label|placeholder|hint|text|message|msg|title|field|input|name|type|url|uri|path|route|endpoint|header|param|regex|pattern|length|min|max|count|policy|reset|confirm|error|errors|prompt|description|selector|class|icon|mode|format|strength|visible|visibility|expires?|expiry|ttl|storagekey|cookiename|keyname|env|var)$/i;

/** Values that start like an instruction or a filler, not a secret: "your-key-here", "<key>", "xxxx". */
const PLACEHOLDER_START =
  /^(?:x{3,}|\*{3,}|\.{3}|<|\[|(?:your|my|insert|enter|add|put|paste|replace|example|placeholder|dummy|sample|todo|tbd|redacted|change[-_]?me|set[-_]?me|fill[-_]?(?:me|in)|(?:generate|random)[-_ ](?:a|an|one|your|long|random|string|secret|value|key|token)|(?:a|some)[-_ ](?:long[-_ ])?random)(?:[\W_]|$))/i;
/** Default words that are placeholders only on their own, or with digits after: "changeme123", "postgres". */
const PLACEHOLDER_WORD =
  /^(?:changeme|changeit|none|null|undefined|secret|password|passwd|pass|pw|postgres|mysql|admin|root|test|testing|dev|local|default|example|placeholder)\d*$/i;
// Also made-up and well-known values seen in M7's tuning repos: "sk-proj-FAKE…", "sk-test_not_used_as_…",
// "get_a_key_from_aws", and Azurite's public development account ("devstoreaccount1").
const PLACEHOLDER_ANYWHERE = /xxxx|\.\.\.|your[_-]|[_-]here\b|<|>|\{\{|\$\{|%\(|fake|not[_-]?used|get[_-]?a[_-]?key|devstoreaccount1/i;

/**
 * Made-up test values in plain words: "test-token-123", "test_secret", "test-key-1" (M8: Outline's .env.test). Only
 * lower-case words and a short number: "test-Xk29aQ81mZp" or "test_dHar4XY7…" look random and still count (M8 code
 * review).
 */
const TEST_WORDS = /^test(?:[-_][a-z]+)+(?:[-_]?\d{1,4})?$/;

export function isPlaceholder(value) {
  return PLACEHOLDER_START.test(value) || PLACEHOLDER_WORD.test(value) || PLACEHOLDER_ANYWHERE.test(value) || TEST_WORDS.test(value);
}

/** Real keys are random: they mix letters and digits. */
function looksRandom(value) {
  return /[0-9]/.test(value) && /[A-Za-z]/.test(value);
}

/** Reads the "role" from a JWT's middle part, without trusting or checking it. */
export function jwtRole(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    return payload && typeof payload === "object" ? String(payload.role ?? "") : "";
  } catch {
    return "";
  }
}

/** A secret-named value that is really a secret, not a label, setting name or placeholder. */
function namedValueIsSecret(name, value) {
  const last = name.split(".").pop().replace(/["'$]/g, "");
  if (NOT_SECRET_NAME.test(last)) return false;
  if (/\s/.test(value) || isPlaceholder(value)) return false;
  // M7 tuning, each as narrow as what the repos showed (the code review of the first version found it dropped real
  // weak secrets like SESSION_SECRET = "keyboardcatbakery", which let anyone forge sign-ins):
  // - counting AI text, not a secret: tokenizerModel, tokensPerMessage, maxTokens;
  if (/tokeniz|tokens?(?:Per|Count|Used|Limit|Usage)|maxTokens|max_tokens/i.test(last)) return false;
  // - fetch's `credentials` option: "same-origin", "include" or "omit";
  if (/^credentials$/i.test(last) && /^(?:same-origin|include|omit)$/.test(value)) return false;
  // - the value is the name itself (refreshToken = 'refreshToken'), or ends with it when the name isn't a password or
  //   secret (tokens: 'nameTokens'); never "holds it anywhere": SESSION_SECRET = "bakerySessionSecretKey" is a secret.
  const bare = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const nameLast = bare(last);
  if (/^[A-Za-z_-]+$/.test(value) && nameLast.length >= 5 && (bare(value) === nameLast || (!/pass|pwd|secret/i.test(last) && bare(value).endsWith(nameLast)))) return false;
  // - a word in another language with no digit or symbol (clientSecret: "クライアントシークレット"); not a chosen
  //   password with a digit ("Contraseña2024!").
  if (/^\p{L}+$/u.test(value) && /[^\x20-\x7e]/.test(value)) return false;
  // - a package version: "@aws-sdk/credential-providers": "^3.1045.0", "~1.2.x", "workspace:*";
  if (/^(?:[\^~<>=]*\s*\d+(?:\.(?:\d+|x|\*)){1,3}(?:-[0-9A-Za-z.]+)?|workspace:\S*|npm:\S+)$/.test(value)) return false;
  // - for a token or key (not a password or secret, which people do choose by hand), a snake_case word list with no
  //   digit: requested_token_use: 'on_behalf_of'. Real tokens and keys are random.
  if (!/pass|pwd|secret/i.test(last) && /^[a-z]+(?:_[a-z]+)+$/.test(value)) return false;
  // A name for a secret, like "sb-auth-token": lower-case words joined by dashes, one of them a secret word.
  if (SECRET_WORD_RE.test(value) && /^[a-z]+(?:[-_.][a-z]+)+$/.test(value)) return false;
  if (/^[A-Z][A-Z0-9_]+$/.test(value)) return false; // the name of a setting: "OPENAI_API_KEY"
  // A single ordinary word: "Passwort" (translations are skipped by their folder). At most 12 letters: a longer run,
  // like "keyboardcatbakery", is a secret chosen by hand (M7 code review).
  if (/^[A-Za-z][a-z]{1,11}$/.test(value)) return false;
  if (/^(https?:\/\/|\/|\.\/|#)/.test(value)) return false; // a web address or a path
  if (/^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/.test(value)) return false; // a translation key: "auth.password.label"
  if (/^(process\.env|import\.meta\.env|Deno\.env)/.test(value)) return false;
  if (/\(\?[:=!<]|\\[dswbDSWB]|\[\^/.test(value)) return false; // a pattern (regular expression), not a secret
  return true;
}

/**
 * Finds the strongest secret on one line, or null. Returns { what, confidence, evidence, value }:
 * `evidence` is masked and may be shown; `value` is the raw secret, used only to compare findings (it is
 * never put in a finding).
 * - `context` is the text of the nearby lines, used to tell a Firebase web config (public) from other
 *   Google keys.
 * - `strongOnly` returns only the "sure" kinds (provider keys, service role keys, private keys, passwords in
 *   web addresses), skipping the guesses made from names.
 */
export function secretOnLine(line, { path = "", context = "", strongOnly = false, next } = {}) {
  for (const p of PROVIDER_KEYS) {
    for (const m of line.matchAll(p.re)) {
      const v = m[0];
      if (isPlaceholder(v) || (!p.plain && !looksRandom(v))) continue;
      return { what: p.what, confidence: "sure", evidence: mask(v), value: v };
    }
  }
  // Keys that are public by design are blanked out, so the generic patterns below can't flag them under
  // their name ("apiKey", "anonKey"), while a real secret on the same line is still found.
  let rest = line;
  for (const re of PUBLIC_KEYS) rest = rest.replace(re, "");
  let unknownToken = null;
  for (const m of line.matchAll(JWT)) {
    const role = jwtRole(m[0]);
    if (role === "anon") {
      rest = rest.replace(m[0], ""); // Supabase's public key, meant for the browser
      continue;
    }
    if (role === "service_role") {
      return { what: "Supabase service role key (full access to your database)", confidence: "sure", evidence: mask(m[0]), value: m[0] };
    }
    unknownToken ??= { what: "access token (JWT)", confidence: "likely", evidence: mask(m[0]), value: m[0] };
  }
  if (unknownToken && !strongOnly) return unknownToken;
  if (PRIVATE_KEY.test(line) && !stubKey(line, next)) {
    return { what: "private key", confidence: "sure", evidence: "-----BEGIN … PRIVATE KEY-----", value: line.trim() };
  }
  for (const m of line.matchAll(URL_PASSWORD)) {
    const [, scheme, user, password, host] = m;
    if (isPlaceholder(password) || /[{}$]/.test(password + user)) continue; // built from settings: ${token}
    if (LOCAL_HOST.test(host) || !host.includes(".")) continue; // this computer, or a local service name
    const what = /^(postgres(ql)?|mysql|mariadb|mongodb(\+srv)?|redis|rediss|amqps?)$/i.test(scheme)
      ? "database password in a web address"
      : "password in a web address";
    // The user name is masked too: in some addresses the user name is the token.
    return { what, confidence: "sure", evidence: `${scheme}://${mask(user)}:${mask(password)}@${host}`, value: `${user}:${password}@${host}` };
  }
  if (strongOnly) return null;
  for (const m of line.matchAll(GOOGLE_KEY)) {
    if (FIREBASE_WEB_CONFIG.test(context || line)) {
      rest = rest.replace(m[0], ""); // a Firebase web config: public by design
      continue;
    }
    return { what: "Google API key", confidence: "likely", evidence: mask(m[0]), value: m[0] };
  }
  const head = rest.length > NAMED_MAX_LINE ? rest.slice(0, NAMED_MAX_LINE) : rest;
  if (!SECRET_WORD_RE.test(head)) return null;
  for (const m of head.matchAll(NAMED_QUOTED)) {
    const [, name, , value] = m;
    if (!namedValueIsSecret(name, value)) continue;
    return { what: `secret value for "${name}"`, confidence: "likely", evidence: mask(value), value };
  }
  if (CONFIG_FILE.test(path)) {
    const m = head.match(NAMED_BARE);
    if (m && namedValueIsSecret(m[1], m[2]) && !/^[$%!]/.test(m[2])) {
      return { what: `secret value for "${m[1]}"`, confidence: "likely", evidence: mask(m[2]), value: m[2] };
    }
  }
  return null;
}

/** True for a key that is public by design: Stripe or Supabase publishable keys, Supabase's anon key. */
export function isPublicKey(value) {
  const v = String(value).trim();
  if (PUBLIC_KEYS.some((re) => new RegExp(`^${re.source}$`).test(v))) return true;
  return new RegExp(`^${JWT.source}$`).test(v) && jwtRole(v) === "anon";
}

/**
 * A code line with any secret in it masked, as in the checker's findings (decision 7: keys are never shown in
 * full): each secret the checker would find keeps only its start. A long run of key-like characters that
 * mixes capitals, small letters and digits (the body of a private key, a token, even inside quotes) is masked
 * too: hiding a long hash by mistake costs nothing.
 */
export function maskSecrets(text, path = "") {
  let s = String(text).replace(/[A-Za-z0-9+/=]{40,}/g, (v) => (/[A-Z]/.test(v) && /[a-z]/.test(v) && /\d/.test(v) ? mask(v) : v));
  // Until none is left (M7 security review: a 6th key on one line was shown in full). Each pass masks at least one
  // key, which makes the text shorter, so the passes are bounded by its length.
  for (let i = 0, most = Math.ceil(s.length / 8) + 1; i < most; i++) {
    const hit = secretOnLine(s, { path });
    if (!hit?.value || !s.includes(hit.value)) break;
    s = s.split(hit.value).join(mask(hit.value));
  }
  return s;
}
