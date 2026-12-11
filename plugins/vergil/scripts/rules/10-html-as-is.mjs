// Check 10: visitors' HTML is shown as-is.
// HTML put straight into the page (dangerouslySetInnerHTML, innerHTML, insertAdjacentHTML, v-html, Svelte's
// {@html}) from a value that isn't fixed text and isn't passed through a cleaner (DOMPurify, sanitize-html…).
// JSON.stringify is fine (structured data for search engines). "Likely": the value may be the owner's own
// content rather than a visitor's.
import { finding } from "../lib/findings.mjs";
import { blankComments, lineFinder } from "../lib/code.mjs";
import { callText, codeFiles, TEST_FILE } from "../lib/routes.mjs";

const FILES = /\.(m?[jt]sx?|vue|svelte|html?)$/i;
// A cleaner is known by its name, including the app's own (sanitizeBio, escapeForHtml): found in the M2
// round, where Opus wrote its own cleaner and the check said the HTML wasn't cleaned.
const CLEANER = /\b(DOMPurify\.sanitize|(?:sanitize|purify|escape)\w*|xss|filterXSS|he\.encode|JSON\.stringify)\s*\(/i;
// A trailing comma counts too: `__html: "&nbsp;",` written over several lines (M7 tuning).
const FIXED_TEXT = /^\s*(?:(["'])(?:(?!\1)[^\\]|\\.)*\1|`[^`$]*`|null|undefined)?\s*,?\s*$/;
/**
 * A const's whole value is fixed text: a string, or a template with no ${…}, ending the statement: a ";", the end, or
 * a line break not followed by a line that carries on (`.replace(…)`, `+ bio`, `? a : b`). Read in place.
 */
const FIXED_CONST = /(?:(["'])(?:(?!\1)[^\\\n]|\\.)*\1|`[^`$]*`)[ \t]*(?:;|$|\r?\n(?![ \t\r\n]*[.+\-*/?:|&,[(`]))/y;

/**
 * The rest of a statement from `start`: up to a ";" or a line break outside brackets, so a call written over
 * several lines is read whole, and the next statement (in code without semicolons) isn't. At most 600
 * characters.
 */
function statement(text, start) {
  let depth = 0;
  const end = Math.min(text.length, start + 600);
  for (let i = start; i < end; i++) {
    const c = text[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (--depth < 0) return text.slice(start, i);
    } else if (depth === 0 && (c === ";" || c === "\n")) return text.slice(start, i);
  }
  return text.slice(start, end);
}

/**
 * The value after `el.innerHTML =`: the rest of the line, or a whole template written over several lines (M9 tuning:
 * an error box's fixed `<div>…</div>` template was read as its first line only, a lone backtick, and flagged). A
 * template with ${…} or a backtick inside stays unfixed, so it's still flagged.
 */
function assigned(t, end) {
  const close = t[end] === "`" ? t.indexOf("`", end + 1) : -1;
  if (close < 0) return carriedOn(t, end);
  return t.slice(end, close + 1) + carriedOn(t, close + 1);
}

/**
 * The rest of an expression from `from`: up to a ";", or a line break not followed by a line that carries on
 * (`.replace(…)`, `+ comment.text`, `? a : b`), as FIXED_CONST reads it (M9 code review: a template followed by
 * `.replace("{{name}}", comment.author)` on the next line was read as fixed text).
 */
function carriedOn(t, from) {
  for (let at = from; ; ) {
    const nl = t.indexOf("\n", at);
    const semi = t.indexOf(";", at);
    if (semi >= 0 && (nl < 0 || semi < nl)) return t.slice(from, semi);
    if (nl < 0) return t.slice(from);
    if (!/^[ \t\r\n]*[.+\-*/?:|&,[(`]/.test(t.slice(nl + 1, nl + 200))) return t.slice(from, nl);
    at = nl + 1;
  }
}

/**
 * Whether a value read over several lines (`assigned`) is cleaned in every part: its first part (a whole template, or
 * the first line) and each line that carries it on must be fixed text or pass through a cleaner. One cleaner anywhere
 * isn't enough (M9 code review: `el.innerHTML = post.body` with `+ escapeHtml(post.author)` on the next line was
 * flagged before the value was read whole, and wasn't after). A value on one line is read as before.
 */
function cleanedEachPart(value) {
  if (!value.includes("\n")) return CLEANER.test(value);
  const close = value.startsWith("`") ? value.indexOf("`", 1) : -1;
  const cut = close >= 0 ? close + 1 : value.indexOf("\n");
  const parts = [value.slice(0, cut), ...value.slice(cut).split("\n")].map((p) => p.trim().replace(/^[.+\-*/?:|&,]+\s*/, "")).filter(Boolean);
  return parts.every((p) => FIXED_TEXT.test(p) || CLEANER.test(p));
}

/**
 * The chart component that shadcn/ui ships, which Lovable, Bolt and v0 apps nearly all carry (`components/ui/chart`):
 * it writes the chart's colour settings into a <style> tag, from the app's own chart settings, not a visitor's text.
 * Known by its file (`components/ui/chart`) and its exact start: a <style> element whose HTML is
 * `Object.entries(THEMES).map(([theme, prefix]) => \`${prefix} [data-chart=${id}]…` (M9 tuning: 7 of 24 "likely"
 * findings on 10 apps). Anything else in a <style> tag is still read as usual.
 */
const CHART_FILE = /(?:^|\/)components\/ui\/chart\.[jt]sx?$/;
const CHART_STYLE =
  /<style\s+dangerouslySetInnerHTML\s*=\s*\{\{\s*__html\s*:\s*Object\.entries\(\s*THEMES\s*\)\s*\.map\(\s*\(\s*\[\s*theme\s*,\s*prefix\s*\]\s*\)\s*=>\s*`\s*\$\{prefix\}\s*\[data-chart=\$\{id\}\]/y;

/** Where HTML goes into the page, and how to read the value that goes in. */
const SINKS = [
  { re: /dangerouslySetInnerHTML\s*=\s*\{\{\s*__html\s*:\s*/g, value: (t, end) => t.slice(end, t.indexOf("}}", end) === -1 ? end + 200 : t.indexOf("}}", end)) },
  { re: /\.(?:innerHTML|outerHTML)\s*\+?=(?!=)\s*/g, value: assigned, eachPart: true },
  { re: /\binsertAdjacentHTML\s*\(/g, value: (t, end) => callText(t, end - 1).slice(1, -1).split(",").slice(1).join(",") },
  { re: /\bv-html\s*=\s*"/g, value: (t, end) => t.slice(end, t.indexOf('"', end)) },
  { re: /\{@html\s+/g, value: (t, end) => t.slice(end, t.indexOf("}", end)) },
];

export default {
  check: 10,
  id: "html-as-is",
  title: "Visitors' HTML is shown as-is",
  consequence: "One visitor can put a script into the page that runs in other people's browsers and acts as them.",
  run(project) {
    const out = [];
    const blanked = new Map(codeFiles(project).map((f) => [f.path, f.text])); // already worked out once
    for (const file of project.files) {
      if (!FILES.test(file.path) || TEST_FILE.test(file.path)) continue;
      const text = blanked.get(file.path) ?? blankComments(file.text ?? file.lines.join("\n"));
      const lineAt = lineFinder(text);
      // Names that hold cleaned HTML: const clean = DOMPurify.sanitize(html), also over several lines
      // (const html = useMemo(\n () => DOMPurify.sanitize(bio), …)).
      const cleaned = new Set(
        [...text.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*/g)].filter((m) => CLEANER.test(statement(text, m.index + m[0].length))).map((m) => m[1]),
      );
      // Names that hold fixed text written in this file: const PRINT_STYLES = `@media print { … }` (a false alarm in
      // the second safety-net round, 2026-11-17). Only const, only text with no ${…} in it, and only when every
      // declaration of that name in the file is such a const (another function's `const html = bio` isn't).
      // A name can also be a parameter, a loop variable or another scope's const, so a candidate counts only when the
      // file uses that name nowhere but in its one declaration and the places it is put into the page (security
      // review, 2026-11-17: `(message) => { chat.innerHTML += message }` next to `const message = "<em>…</em>"`).
      const candidates = new Set();
      for (const m of text.matchAll(/\bconst\s+([\w$]+)\s*(?::\s*string\s*)?=\s*/g)) {
        FIXED_CONST.lastIndex = m.index + m[0].length;
        if (FIXED_CONST.test(text)) candidates.add(m[1]);
      }
      const hits = SINKS.flatMap((sink) => [...text.matchAll(sink.re)].map((m) => ({ at: m.index, value: sink.value(text, m.index + m[0].length), eachPart: sink.eachPart })));
      const fixed = new Set(
        [...candidates].filter((name) => {
          const uses = text.match(new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`, "g"))?.length ?? 0;
          return uses === 1 + hits.filter((x) => x.value.trim() === name).length;
        }),
      );
      const seen = new Set();
      for (const { at, value, eachPart } of hits) {
        if (FIXED_TEXT.test(value) || (eachPart ? cleanedEachPart(value) : CLEANER.test(value)) || cleaned.has(value.trim()) || fixed.has(value.trim())) continue;
        const style = text.lastIndexOf("<style", at);
        if (CHART_FILE.test(file.path) && style >= 0 && at - style < 40) {
          CHART_STYLE.lastIndex = style;
          if (CHART_STYLE.test(text)) continue;
        }
        const line = lineAt(at);
        if (seen.has(line)) continue;
        seen.add(line);
        out.push(finding({ check: 10, file: file.path, line, confidence: "likely", what: "HTML is put into the page without being cleaned first" }));
      }
    }
    return out;
  },
};
