// Check 9: the app runs code or database commands built from what visitors send.
// High-certainty parts only: in a request handler, an SQL command, a system command or `eval` whose text is
// joined together (`${…}` or +) from a value that came from the browser. Only the command text counts:
// placeholders ($1, ?) keep the visitor's value apart from it, so values passed beside it are fine, and so are
// Prisma's and Drizzle's tagged queries (sql`…`), which use placeholders by themselves.
import { finding } from "../lib/findings.mjs";
import { codeFiles, browserValues, callText, FROM_BROWSER, lineIn } from "../lib/routes.mjs";

const SQL_WORDS = /\b(select|insert\s+into|update|delete\s+from|where|order\s+by)\b/i;
const SINKS = [
  { kind: "sql", re: /(?<![\w$])(?:query|execute|raw|unsafe|\$queryRawUnsafe|\$executeRawUnsafe)\s*\(/g, what: "an SQL command is built from what a visitor sent" },
  { kind: "shell", re: /(?<![\w$.])(?:exec|execSync)\s*\(|\b(?:child_process|cp|childProcess)\.(?:exec|execSync)\s*\(/g, what: "a system command is built from what a visitor sent" },
  { kind: "code", re: /(?<![\w$.])eval\s*\(|\bnew\s+Function\s*\(|\bvm\.runIn(?:New|This)?Context\s*\(/g, what: "code is run from what a visitor sent" },
];

const TEMPLATE = /`((?:[^`\\]|\\.)*)`/g;
const STRING = /(["'])(?:(?!\1)[^\\\n]|\\.)*\1/g;

/** The first argument of a call's argument text: up to the first comma outside brackets and quotes. */
function firstArg(args) {
  let depth = 0;
  let quote = "";
  for (let i = 0; i < args.length; i++) {
    const c = args[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === "," && depth === 0) return args.slice(0, i);
  }
  return args;
}

/**
 * Whether a command's text joins a visitor's value into it: "direct" when the request itself is in it
 * (req.body.q), "via" when a name that holds it is. For SQL the fixed text must look like SQL.
 */
function joined(text, hasTaint, sql) {
  let result = null;
  const note = (expr) => {
    if (!hasTaint(expr)) return;
    result = FROM_BROWSER.test(expr) ? "direct" : (result ?? "via");
  };
  for (const m of text.matchAll(TEMPLATE)) {
    // A tagged template (sql`…`, Prisma.sql`…`) turns ${…} into placeholders by itself.
    if (/[\w$\]]$/.test(text.slice(0, m.index))) continue;
    const fixed = m[1].replace(/\$\{[^}]*\}/g, " ");
    if (sql && !SQL_WORDS.test(fixed)) continue;
    for (const i of m[1].matchAll(/\$\{([^}]*)\}/g)) note(i[1]);
  }
  const strings = text.match(STRING) ?? [];
  if (/\+/.test(text) && (!sql || strings.some((s) => SQL_WORDS.test(s)))) {
    for (const part of text.replace(STRING, '""').split("+")) if (!/^\s*""\s*$/.test(part)) note(part);
  }
  return result;
}

/** The value given to a name: a whole template literal (it may span lines), or the rest of the line. */
function declaredValue(text, start) {
  if (text[start] === "`") {
    TEMPLATE.lastIndex = start;
    const m = TEMPLATE.exec(text);
    TEMPLATE.lastIndex = 0;
    if (m && m.index === start) return m[0];
  }
  return text.slice(start).split(/[;\n]/)[0];
}

export default {
  check: 9,
  id: "built-from-input",
  title: "The app runs commands built from what visitors type",
  consequence: "Someone can type something that runs as a command, or reads, changes or deletes your whole database.",
  run(project) {
    const out = [];
    for (const file of codeFiles(project)) {
      for (const h of file.handlers) {
        if (!SINKS.some((s) => h.text.search(s.re) !== -1)) continue; // no command in this handler
        const { hasTaint } = browserValues(h);
        const lineOf = (index) => lineIn(h, index);
        const seen = new Set();
        const add = (index, kind, how) => {
          const line = lineOf(index);
          if (seen.has(line)) return;
          seen.add(line);
          const sink = SINKS.find((s) => s.kind === kind);
          out.push(finding({ check: 9, file: file.path, line, confidence: how === "direct" ? "sure" : "likely", what: sink.what }));
        };
        // SQL text built first and passed by name: const sql = `SELECT … ${q}`; query(sql)
        const built = new Map();
        for (const m of h.text.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*/g)) {
          const how = joined(declaredValue(h.text, m.index + m[0].length), hasTaint, true);
          if (how) built.set(m[1], { at: m.index, how });
        }
        for (const sink of SINKS) {
          for (const m of h.text.matchAll(sink.re)) {
            const open = m.index + m[0].length - 1;
            const command = firstArg(callText(h.text, open).slice(1, -1));
            let how = joined(command, hasTaint, sink.kind === "sql");
            if (!how && sink.kind !== "sql" && hasTaint(command)) how = FROM_BROWSER.test(command) ? "direct" : "via";
            if (how) {
              add(m.index, sink.kind, how);
              continue;
            }
            const name = /^\s*([\w$]+)\s*$/.exec(command)?.[1];
            if (sink.kind === "sql" && name && built.has(name)) add(built.get(name).at, "sql", built.get(name).how);
          }
        }
      }
    }
    return out;
  },
};
