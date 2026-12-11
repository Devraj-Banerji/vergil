// The shape of a finding, how secrets are masked, and how findings are sorted.
// Rules decide; this file only formats (Vergil's principle: rules decide, the AI only explains).

/** How sure a check is. "confirm" means the user is asked to confirm. */
export const CONFIDENCE = ["sure", "likely", "confirm"];

/** Plain words for each confidence level, for the text report. */
export const CONFIDENCE_WORDS = { sure: "sure", likely: "likely", confirm: "please confirm" };

/**
 * Shows only the start of a secret, never the whole of it (decision 7): at most 8 characters and at most
 * a quarter of its length, then "…".
 */
export function mask(secret) {
  const s = String(secret);
  const keep = Math.min(8, Math.floor(s.length / 4));
  return `${s.slice(0, keep)}…`;
}

/**
 * Makes a finding. `what` is a short label (e.g. "Stripe secret key"); `evidence` must never hold a whole
 * secret, so rules pass masked text only. `commit` (a short commit id) means the problem is in an old
 * commit, not in the files as they are now. Only these fields are kept, so nothing else a rule has (such as
 * a raw secret) can reach the report.
 */
export function finding({ check, file, line, confidence, what, evidence, commit }) {
  if (!Number.isInteger(check)) throw new Error("finding needs a check number");
  if (!CONFIDENCE.includes(confidence)) throw new Error(`unknown confidence: ${confidence}`);
  const f = { check, file, line, confidence, what };
  if (evidence) f.evidence = evidence;
  if (commit) f.commit = commit;
  return f;
}

/** "a Stripe key", "an access token". */
export const withArticle = (what) => (/^[aeiou]/i.test(what) ? `an ${what}` : `a ${what}`);

/** Sorts the files as they are now first, then old commits; then by file, line and check. Drops repeats. */
export function sortFindings(list) {
  const seen = new Set();
  return list
    .filter((f) => {
      const key = `${f.check}|${f.file}|${f.line}|${f.what}|${f.commit ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => Boolean(a.commit) - Boolean(b.commit) || (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.check - b.check));
}
