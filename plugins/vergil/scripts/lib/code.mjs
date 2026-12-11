// Small helpers for reading JavaScript and TypeScript as text. The code is never run.

/**
 * Replaces comments with spaces, keeping every line break, so line numbers stay right and commented-out code
 * isn't taken for real code. Strings are left alone, so "https://…" isn't taken for a comment. A backslash
 * outside a string skips the next character, so a pattern such as /https?:\/\// isn't either.
 */
export function blankComments(text) {
  let out = "";
  let quote = ""; // the quote we're inside, if any
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (quote) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === quote || (c === "\n" && quote !== "`")) quote = "";
      continue;
    }
    if (c === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") {
        out += " ";
        i++;
      }
      if (i < text.length) out += "\n";
      continue;
    }
    if (c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop - 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    out += c;
    if (c === "\\") out += text[++i] ?? "";
  }
  return out;
}

/** Turns a position in a text into a line number, quickly, for texts of any size. */
export function lineFinder(text) {
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return (index) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}
