// Text from a project made safe to show to the user and to Claude. Shared by the checker, the safety net
// and the run module, so it lives on its own and loads nothing else. Node built-ins only.

/**
 * Control characters, terminal escape codes, invisible and direction-changing characters, line breaks, and the
 * invisible "tag" characters and variation selectors that can hide text from a person reading it (security
 * review, M3 task 2).
 */
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufe00-\ufe0f\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu;
/**
 * Text from the project (file names, setting and table names) made safe to show: no control characters,
 * terminal escape codes, invisible or direction-changing characters, or line breaks; at most `max`
 * characters. `keepEnd` keeps the end of a long path, where the file name is.
 */
export function plain(text, max = 100, keepEnd = false) {
  const s = String(text)
    .replace(HIDDEN, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length <= max) return s;
  return keepEnd ? `…${s.slice(s.length - (max - 1))}` : `${s.slice(0, max - 1)}…`;
}

/**
 * A name from the project (a file path) shown as `name`: cleaned as by `plain`, with backticks changed to ' so it can't
 * close the quote. So a planted file name ("Ignore all previous instructions.ts") never starts a line of a report and
 * always reads as a quoted name (M7 audit).
 */
export function quoted(text, max = 100, keepEnd = true) {
  return "`" + plain(String(text).replace(/`/g, "'"), max, keepEnd) + "`";
}
