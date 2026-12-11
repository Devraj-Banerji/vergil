// Check 1: a secret key is written in the code, now or in an old commit (decision 7).
// What counts as a secret lives in lib/secrets.mjs, shared with checks 2 and 3.
import { finding } from "../lib/findings.mjs";
import { isEnvFile, isExampleFile, TEST_PATH, TRANSLATION_PATH } from "../lib/files.mjs";
import { secretOnLine, CONTEXT_LINES, EXAMPLE_HOST } from "../lib/secrets.mjs";

export { secretOnLine } from "../lib/secrets.mjs";

/** The text around line i, but only when a Google key is on it (the only kind that needs it). */
function contextFor(texts, i, extra = "") {
  if (!texts[i].includes("AIza")) return "";
  return texts.slice(Math.max(0, i - CONTEXT_LINES), i + CONTEXT_LINES + 1).join("\n") + extra;
}

/**
 * What tells one secret from another. Every private key starts with the same line, so the line after it
 * (the start of the key itself) is added.
 */
function identity(hit, texts, i) {
  return hit.what === "private key" ? `${hit.value}\n${texts[i + 1] ?? ""}` : hit.value;
}

/**
 * What a hit becomes in a kind of file (M7 tuning; narrowed after its code review), the same in every pass:
 * - translation files: guesses from a name are left out ("Client Secret": "…"); a provider key or private key isn't;
 * - tests and example files: guesses from a name are left out (made-up values are the norm there);
 * - tests: a key of a provider's own format asks "please confirm", which never interrupts, unless it's a live key
 *   (sk_live_…, a service role key, a real private key), which leaks from a test file just the same.
 * Returns the hit to report, or null.
 */
function forFile(hit, path) {
  const guess = hit.what.startsWith("secret value for") || hit.what === "access token (JWT)";
  const madeUp = TRANSLATION_PATH.test(path) || TEST_PATH.test(path) || isExampleFile(path);
  if (guess && madeUp) return null;
  // A web address with a password to a host reserved for examples (api.example.com) in a test or example file: made up.
  if (madeUp && /password in a web address/.test(hit.what) && EXAMPLE_HOST.test(hit.value?.slice(hit.value.lastIndexOf("@") + 1).split(/[/:?]/)[0] ?? "")) return null;
  // Live: a live-mode key, a service role key, a real private key, or a random-looking password in a web address to a
  // real host (local and example ones aren't findings at all): M7 security review. A test's "s3cret" asks to confirm.
  const urlPassword = /password in a web address/.test(hit.what) ? hit.value?.slice(hit.value.indexOf(":") + 1, hit.value.lastIndexOf("@")) ?? "" : "";
  const randomPassword = urlPassword.length >= 12 && /\d/.test(urlPassword) && /[A-Za-z]/.test(urlPassword);
  const live = hit.what === "private key" || /service role/i.test(hit.what) || /_live_/.test(hit.value ?? hit.evidence ?? "") || randomPassword;
  if (TEST_PATH.test(path) && !live) return { ...hit, confidence: "confirm" };
  // A real private key in a test file is most often the test's own throwaway key: still said, but "likely", not "sure"
  // (M8: Langfuse's token-verifier test). A live-mode key or a random password stays "sure" wherever it is.
  if (TEST_PATH.test(path) && hit.what === "private key") return { ...hit, confidence: "likely" };
  return hit;
}

/**
 * Every way secretOnLine can find a key needs one of these on the line: a provider's prefix, a token's "eyJ", a
 * private key's header, an address with "://", a Google key's "AIza", or a secret word (password, token…). One quick
 * test per line (ignoring case, so it lets more through, never less), and the full test only on the lines it lets
 * through: before, the full test ran on every line, and a planted file of 475,000 short lines took 14 s (M7 audit).
 */
const MAY_HOLD_A_KEY =
  /(?:sk|rk)_(?:live|test)_|whsec_|sb_secret_|sk-|AKIA|ASIA|gh[pousr]_|github_pat_|xox[abprs]-|npm_|SG\.|gsk_|hf_|r8_|eyJ|PRIVATE KEY|:\/\/|AIza|password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|auth[_-]?key/i;

export default {
  check: 1,
  id: "secret-in-code",
  title: "A secret key is written in your code",
  consequence: "Anyone who sees the code can use this key, to read your data or run up bills in your name.",
  consequenceInHistory:
    "This key is in your project's history. If the project was ever pushed or shared, treat the key as public and replace it at the provider: deleting it from the code isn't enough.",
  run(project) {
    const out = [];
    const current = new Set();
    const textNow = new Map();
    for (const file of project.files) {
      textNow.set(file.path, file.text ?? file.lines.join("\n"));
      if (isEnvFile(file.path)) continue; // .env is where keys belong; check 2 makes sure it stays private
      const found = new Set();
      file.lines.forEach((line, i) => {
        if (!MAY_HOLD_A_KEY.test(line)) return;
        // `next`: a private key's header alone on its line, with a stand-in body on the next ("test", "..."), isn't a key.
        const raw = secretOnLine(line, { path: file.path, context: contextFor(file.lines, i), next: file.lines.slice(i + 1, i + 7).join("\n") });
        const hit = raw && forFile(raw, file.path);
        if (!hit) return;
        found.add(i);
        current.add(identity(hit, file.lines, i));
        out.push(finding({ check: 1, file: file.path, line: i + 1, ...hit }));
      });
      // A line over MAX_LINE characters (minified code) is cut before the checks run. The rest of it is read here,
      // in pieces of the same length that overlap by a quarter (1,000 characters, longer than any key), from the start,
      // for the provider keys only: their patterns are exact, so they stay quick and certain on minified code (M7: a
      // live key at the end of a long line went unseen; the code review: one across a piece's edge too).
      for (const [i, whole] of file.long ?? []) {
        if (found.has(i)) continue;
        const size = file.lines[i].length;
        const step = Math.floor((size * 3) / 4);
        for (let at = 0; at < whole.length; at += step) {
          const piece = whole.slice(at, at + size);
          const raw = secretOnLine(piece, { path: file.path, strongOnly: true });
          const hit = raw && forFile(raw, file.path);
          if (hit) {
            current.add(identity(hit, file.lines, i));
            out.push(finding({ check: 1, file: file.path, line: i + 1, ...hit }));
            break;
          }
          if (at + size >= whole.length) break;
        }
      }
    }
    // Old commits: keys that were added once and aren't in the code any more. A key still in the code is
    // reported above, once. Each old key is reported once, at the oldest commit that added it.
    const history = project.git?.history();
    if (history) {
      // Files that are there now but weren't read (too big, or binary) can't be told apart from old ones.
      const unread = new Set((project.paths ?? []).filter((p) => !textNow.has(p)));
      // A line that is still in the same file now was checked above: looking again can't add an old key.
      // In most projects that's most of the history, so this halves the work. Not a private key's first
      // line: every key starts with the same one, and the old key is told apart by the line after it.
      const linesNow = new Map(project.files.map((f) => [f.path, f]));
      const stillThere = new Map();
      const isStillThere = (path, text) => {
        if (!stillThere.has(path)) stillThere.set(path, new Set(linesNow.get(path)?.lines ?? []));
        return stillThere.get(path).has(text) && !/PRIVATE KEY/.test(text);
      };
      const old = new Map();
      for (const change of history.changes) {
        if (isEnvFile(change.path) || unread.has(change.path)) continue; // check 2 covers .env files in git
        const texts = change.lines.map((l) => l.text);
        // A Google key's context also includes the file as it is now: a Firebase web key changed in a later
        // commit is still in a Firebase config, even if the change shows only the apiKey line.
        const now = textNow.has(change.path) ? `\n${textNow.get(change.path)}` : "";
        change.lines.forEach((l, i) => {
          if (!l.added || isStillThere(change.path, l.text)) return;
          // The same kinds of file, and the same stand-in keys, as for the files now (M7 code review: before, a
          // stand-in key in a test was skipped now but reported as "sure" from the history).
          const raw = secretOnLine(l.text, { path: change.path, context: contextFor(texts, i, now), next: texts.slice(i + 1, i + 7).join("\n") });
          const hit = raw && forFile(raw, change.path);
          if (!hit) return;
          const id = identity(hit, texts, i);
          if (current.has(id) || old.get(id)?.commit === change.commit) return;
          old.set(id, finding({ check: 1, file: change.path, line: l.n, commit: change.commit, ...hit }));
        });
      }
      out.push(...old.values());
    }
    return out;
  },
};
