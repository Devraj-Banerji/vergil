// Check 11: passwords or tokens are written to logs.
// A log call (console.log, logger.info…) whose values, not its message text, include a password, token,
// secret, cookie or authorization header (sure), a server secret from the settings (sure), or the whole
// request body or headers, which usually carry them (likely). "Password changed" in a message is fine, and
// so is logging only whether a secret is there (token ? "yes" : "no", !!token, token.length).
import { finding } from "../lib/findings.mjs";
import { lineFinder } from "../lib/code.mjs";
import { codeFiles, callText } from "../lib/routes.mjs";
import { serverOnlyName, browserPrefix } from "../lib/env.mjs";

// Also an app's own log helpers, logError(…), logWarn(…) (M7 tuning: a real advisory logged the request body this way).
const LOG = /(?<![\w$])(?:console\.(?:log|info|debug|warn|error|trace|dir)|logger\.(?:log|info|debug|warn|error|trace|fatal)|log\.(?:info|debug|warn|error)|log(?:Error|Warn|Warning|Info|Debug))\s*\(/g;
const SECRET_VALUE =
  /(?:^|[^\w$])(?:[\w$]+\.)*(password|passwd|pwd|secret|clientSecret|secretKey|privateKey|token|authToken|accessToken|refreshToken|idToken|sessionToken|jwt|apiKey|api_key|authorization|cookie|cookies|creditCard|cardNumber|cvv)\b/gi;
const WHOLE_REQUEST = /\b(?:req|request)\.(body|headers|cookies)\b(?!\s*(?:\.|\[|\())/;
/** Names that are often not a secret at all: only "likely" (M8), unless the log is about signing in (AUTH_WORDS). */
const GENERIC = /^(?:token|cookie|cookies)$/i;
// Whole words only: "authors" or "authority" isn't about signing in (M8 code review). In a path, a folder or a part of
// a file name between separators (server/auth/…, auth.ts, magic-login.ts).
const AUTH_TEXT = /\b(?:auth|authenticat\w*|authoriz\w*|log[-_ ]?in|sign[-_ ]?in|sessions?|otp|oauth\w*|jwt|passwords?|credentials?|bearer|verif\w*)\b/i;
const AUTH_PATH = /(?:^|[/._-])(?:auth|authentication|login|signin|session|sessions|otp|oauth|oauth2|jwt|password|credentials?)(?=[/._-]|$)/i;
/**
 * A guard just above, still open, that runs the log only on a developer's computer: `if (env.isDevelopment) {` or
 * `if (process.env.NODE_ENV === "development") {` with no `}` after it, or the same `if (…)` on the line just above
 * with no brace. Only that whole condition: `if (!isDev)` or `if (isDev || debug)` doesn't count, nor
 * `NODE_ENV !== "production"`, which is true on a host that never sets NODE_ENV (M8 code review).
 */
const DEV_ONLY = /\bif\s*\(\s*(?:(?:[\w$]+\.)*NODE_ENV\s*===?\s*["'`]development["'`])\s*\)\s*(?:\{[^}]*|)$/;
// A guard by a name (isDev, env.isDevelopment) is set somewhere Vergil can't see, perhaps as NODE_ENV !== "production",
// true on a host that never sets it: "likely" at most, still a warning (M8 security review).
const DEV_NAMED = /\bif\s*\(\s*(?:[\w$]+\.)*(?:isDev|isDevelopment|IS_DEV)\s*\)\s*(?:\{[^}]*|)$/;

/**
 * Supabase Edge Functions read settings with Deno.env.get("NAME"). It is written as Deno.env.NAME before the quotes
 * are dropped, so it counts like process.env.NAME, presence checks (!!Deno.env.get("NAME")) included.
 */
const denoEnv = (args) => args.replace(/\bDeno\.env\.get\(\s*(["'`])([A-Za-z0-9_]+)\1\s*\)/g, (_, _q, name) => `Deno.env.${name}`);

/** The values in a log call: message text in quotes is dropped; values inside `${…}` are kept. */
// A value right after a name and a dot in the text is part of a name, not a value: `webSearch.${apiKey}` prints a
// setting's name (M8: LibreChat). Only after a name: `key=[${apiKey}]` and `${h}.${p}.${sig}` still print values.
const valuesOnly = (args) =>
  args.replace(/`(?:[^`\\]|\\.)*`/g, (t) => (t.match(/(?<![A-Za-z_][\w$]*\.)\$\{[^}]*\}/g) ?? []).join(" ")).replace(/(["'])(?:(?!\1)[^\\\n]|\\.)*\1/g, '""');

/**
 * Drops the ways of logging only whether a value is there, or of using it as a tool: !!token, typeof token,
 * Boolean(token), token ? … : …, token.length, jwt.decode(…), bcrypt.compare(…). A call that gives the value back
 * (token.trim(), process.env.KEY.toString()) is kept: the secret still reaches the log.
 */
// A token's first few characters aren't the token (token.substring(0, 2) + "****"): at most 4, and never for a
// password, which is short enough that 8 characters is most of it (M7 code review).
const SHORT_CUT = String.raw`(?<![\w$.])(?![\w$.]*(?:pass|pwd))[\w$.]+\??\.(?:substring|substr|slice)\s*\(\s*0\s*,\s*[0-4]\s*\)`;
// Every `[\w$.]+` below starts where a name starts (the lookbehind), so each runs in one pass over the text: without
// it a planted 45 KB log call took past the hook's 10 s (M7 security review).
const withoutPresenceChecks = (values) =>
  values
    // M7 tuning: a field name isn't the secret when its value is plainly harmless ({ token: params.token?.substring(0, 2)
    // + "****" }, { token: "" }, { hasKey: !!key }). Only then: `{ accessToken: tokens.access_token }` logs the token,
    // and the field name is the only clue (M7 security review). First, before the ternary step below.
    // A plain value ends right there (`{ token: "" }`), or the field name keeps its meaning: strings become "", so
    // `{ Authorization: "Bearer " + key }` must not count as plain.
    .replace(new RegExp(String.raw`([{,]\s*)[\w$]+\s*:\s*(?=(?:""|\d[\w.]*|true|false|null|undefined)\s*[,}]|!+\s*(?:[\w$.]|\?\.)+\s*[,}]|mask\w*\s*\(|redact\w*\s*\(|${SHORT_CUT})`, "gi"), "$1 ")
    // With `?.` too: !!res?.headersSent, typeof res?.cookie, Boolean(tokens?.idToken) (M8: LibreChat). Only `?.`: a
    // ternary's bare `?` ends the name (`!ok?secret:''` still logs the secret, M8 code review).
    .replace(/!!?\s*(?:[\w$.]|\?\.)+/g, " ")
    .replace(/\btypeof\s+(?:[\w$.]|\?\.)+/g, " ")
    .replace(/\bBoolean\s*\(\s*(?:[\w$.]|\?\.)+\s*\)/g, " ")
    // Only a value's field names (Object.keys(response.authToken ?? {})): M8, Langfuse.
    .replace(/\bObject\.keys\s*\(\s*(?:[\w$.]|\?\.)+/g, " (")
    .replace(/(?<![\w$.])[\w$.]+\s*\?(?![.?])/g, " ")
    .replace(/(?<![\w$.])[\w$.]+\??\.(length|size)\b/g, " ")
    .replace(/[\w$]+\s*\.\s*(?:decode|verify|sign|hash|hashSync|compare|compareSync)\s*\(/g, " (")
    // M7 tuning: a secret-named thing's harmless fields aren't the secret (apiKey.id, token.expiresAt).
    .replace(/(?<![\w$.])[\w$.]+\??\.(?:id|name|type|kind|prefix|last4|label|scope|scopes|status|count|createdAt|updatedAt|expiresAt|expires|userId|teamId|token_type|tokenType|expires_in|expiresIn|expires_at)\b/g, " ")
    .replace(new RegExp(SHORT_CUT, "gi"), " ");

export default {
  check: 11,
  id: "secrets-in-logs",
  title: "Passwords or tokens are written to logs",
  consequence: "Anyone who can see these logs (your hosting service, an error tracker, the browser's console) can read them.",
  run(project) {
    const out = [];
    for (const file of codeFiles(project)) {
      const seen = new Set();
      let calls = 0;
      const lineAt = lineFinder(file.text);
      for (const m of file.text.matchAll(LOG)) {
        const line = lineAt(m.index);
        if (seen.has(line)) continue;
        // At most 2,000 characters of one call, and 2,000 calls a file (a real file has far fewer): an unclosed
        // `console.log(` would otherwise read to the end of the file, for every such call (M7 security review).
        if (++calls > 2000) break;
        const open = m.index + m[0].length - 1;
        const args = callText(file.text.slice(open, open + 2000), 0);
        // Not the definition of an app's own log helper (`function logError(message, token) {`, a method, a TypeScript
        // signature `logError(m: string): void;`): its parameters aren't logged values (M7 code review). Only for
        // such names: a ternary's `: {` after console.log(token) isn't a definition (M7 security review).
        if (/^log[A-Z]/.test(m[0])) {
          const rest = file.text.slice(open + args.length, open + args.length + 80);
          if (/\bfunction\s*$|\b(?:async|static|public|private|protected)\s*$/.test(file.text.slice(Math.max(0, m.index - 20), m.index)) || /^\s*(?::[^{=;]*)?\{|^\s*:\s*[^{=;]+;/.test(rest)) continue;
        }
        const values = valuesOnly(denoEnv(args));
        const add = (confidence, what) => {
          seen.add(line);
          out.push(finding({ check: 11, file: file.path, line, confidence, what }));
        };
        // Both on the values without presence checks: `hasSecret: !!process.env.STRIPE_WEBHOOK_SECRET` logs true or
        // false, not the secret (a "sure" false alarm in the safety-net round, 2026-11-17).
        const present = withoutPresenceChecks(values);
        const env = [...present.matchAll(/\b(?:process|Deno)\.env\.([A-Z0-9_]+)/g)].map((e) => e[1]).find((n) => serverOnlyName(n.slice(browserPrefix(n).length)));
        // Every secret-named value counts: the strongest decides how sure (M8 code review: `cookie, apiKey` was
        // "likely" because the bare cookie came first). "token" alone is "sure" only about signing in: its object
        // (session.token), the log's own words ("Failed OTP"), or the file (server/auth.js).
        const strong = (n) => !GENERIC.test(n[1]) || AUTH_TEXT.test(n[0].replace(/^[^\w$]/, "").split(".").at(-2) ?? "") || AUTH_TEXT.test(args) || AUTH_PATH.test(file.path);
        const all = [...present.matchAll(SECRET_VALUE)];
        const named = all.find(strong) ?? all[0];
        const whole = WHOLE_REQUEST.exec(values);
        // M8, from M7's clean copies:
        // - a value only called "token" or "cookie" is often something else (a lock's id, a coupon code, the cookie
        //   helper): "likely", not "sure". A password, a secret, an access or API key keeps "sure";
        // - a log that runs only on a developer's computer (inside `if (NODE_ENV === "development")`) asks to confirm.
        const lineStart = file.text.lastIndexOf("\n", m.index) + 1;
        const above = file.text.slice(Math.max(0, lineStart - 600), Math.max(0, lineStart - 1)).split("\n").slice(-4).join("\n");
        const devOnly = DEV_ONLY.test(above);
        const devNamed = !devOnly && DEV_NAMED.test(above);
        const sure = devOnly ? "confirm" : devNamed ? "likely" : "sure";
        if (env) add(sure, `a log line prints the secret setting "${env}"`);
        else if (named) add(devOnly ? "confirm" : strong(named) && !devNamed ? "sure" : "likely", `a log line prints a ${named[1].toLowerCase().includes("pass") ? "password" : "secret value"} ("${named[1]}")`);
        else if (whole) add(devOnly ? "confirm" : "likely", `a log line prints the whole request ${whole[1]}, which can hold passwords or sign-in tokens`);
      }
    }
    return out;
  },
};
