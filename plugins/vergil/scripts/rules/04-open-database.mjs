// Check 4: the database is open to everyone.
// - Supabase: in supabase/**/*.sql, a table with no row-level security (sure), or a rule that lets anyone
//   change or delete any row: an update, delete or "all" policy that is simply `true` (likely). A policy that
//   lets anyone read, or add a row (a booking form), is often meant, so it isn't flagged.
// - Firebase: Firestore or Storage rules, or Realtime Database rules, that let anyone write, including the
//   "test mode" rule that only checks the date (sure). Rules that only let anyone read aren't flagged.
import { finding } from "../lib/findings.mjs";
import { blankComments, lineFinder } from "../lib/code.mjs";

const SUPABASE_SQL = /(^|\/)supabase\/.*\.sql$/i;
const FIREBASE_RULES = /(^|\/)(firestore|storage)\.rules$/;
const DATABASE_RULES = /(^|\/)database\.rules\.json$/;

/** SQL with comments replaced by spaces (line breaks kept). */
function blankSqlComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/--[^\n]*/g, (m) => " ".repeat(m.length));
}

const NAME = String.raw`(?:"?(\w+)"?\.)?"?(\w+)"?`; // [schema.]table
const CREATE_TABLE = new RegExp(String.raw`\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?${NAME}`, "gi");
const DROP_TABLE = /\bdrop\s+table\s+(?:if\s+exists\s+)?([\w".,\s]+?)\s*(?:\bcascade\b|\brestrict\b|;|$)/gi;
const RENAME = new RegExp(String.raw`\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${NAME}\s+rename\s+to\s+"?(\w+)"?`, "gi");
const RLS = new RegExp(String.raw`\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${NAME}\s+(enable|disable)\s+row\s+level\s+security`, "gi");
const POLICY = new RegExp(String.raw`\bcreate\s+policy\s+(?:"[^"]*"|\w+)\s+on\s+${NAME}([^;]*)`, "gi");

/** A policy condition that lets everyone through: `true`, however it is bracketed. */
const isTrue = (expr) => /^\(*\s*true\s*\)*$/i.test(expr.trim());
const inPublic = (schema) => !schema || schema.toLowerCase() === "public"; // only "public" is reachable with the app's key

function supabase(files) {
  const out = [];
  const tables = new Map(); // name -> { file, line, name, rls, disabled }
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : 1)); // migrations run in name order
  for (const file of sorted) {
    const sql = blankSqlComments(file.text);
    const lineAt = lineFinder(sql);
    const events = [];
    for (const m of sql.matchAll(CREATE_TABLE)) events.push({ at: m.index, kind: "create", schema: m[1], table: m[2] });
    for (const m of sql.matchAll(DROP_TABLE)) {
      for (const part of m[1].split(",")) {
        const t = /^\s*(?:"?(\w+)"?\.)?"?(\w+)"?\s*$/.exec(part);
        if (t) events.push({ at: m.index, kind: "drop", schema: t[1], table: t[2] });
      }
    }
    for (const m of sql.matchAll(RENAME)) events.push({ at: m.index, kind: "rename", schema: m[1], table: m[2], to: m[3] });
    for (const m of sql.matchAll(RLS)) events.push({ at: m.index, kind: m[3].toLowerCase(), schema: m[1], table: m[2] });
    events.sort((a, b) => a.at - b.at);
    for (const e of events) {
      if (!inPublic(e.schema)) continue;
      const name = e.table.toLowerCase();
      const t = tables.get(name);
      if (e.kind === "create") {
        // "create table if not exists" on a table that's already there changes nothing.
        if (!t) tables.set(name, { file: file.path, line: lineAt(e.at), rls: false, name: e.table });
      } else if (e.kind === "drop") {
        tables.delete(name);
      } else if (e.kind === "rename") {
        if (t) {
          tables.delete(name);
          tables.set(e.to.toLowerCase(), { ...t, name: e.to });
        }
      } else if (t) {
        t.rls = e.kind === "enable";
        t.disabled = e.kind === "disable" ? { file: file.path, line: lineAt(e.at) } : null;
      }
    }
    for (const m of sql.matchAll(POLICY)) {
      if (!inPublic(m[1])) continue;
      const body = m[3].replace(/\s+/g, " ");
      if (/\bas\s+restrictive\b/i.test(body)) continue; // a restrictive rule only narrows access
      const command = (/\bfor\s+(all|select|insert|update|delete)\b/i.exec(body)?.[1] ?? "all").toLowerCase();
      if (!["all", "update", "delete"].includes(command)) continue;
      const roles = /\bto\s+([\w\s,]+?)(?=\s+(?:using|with)\b|$)/i.exec(body)?.[1] ?? "public";
      if (/^\s*service_role\s*$/i.test(roles)) continue;
      const using = /\busing\s*(\((?:[^()]|\([^()]*\))*\))/i.exec(body)?.[1];
      const check = /\bwith\s+check\s*(\((?:[^()]|\([^()]*\))*\))/i.exec(body)?.[1];
      if (!(using && isTrue(using)) && !(check && isTrue(check))) continue;
      const action = command === "all" ? "change or delete" : command;
      out.push(finding({ check: 4, file: file.path, line: lineAt(m.index), confidence: "likely", what: `a rule lets anyone ${action} any row in "${m[2]}"` }));
    }
  }
  for (const t of tables.values()) {
    if (t.rls) continue;
    const at = t.disabled ?? t;
    const what = t.disabled ? `row-level security is switched off for table "${t.name}"` : `table "${t.name}" has no row-level security`;
    out.push(finding({ check: 4, file: at.file, line: at.line, confidence: "sure", what }));
  }
  return out;
}

/** One `allow` rule: the operations it allows, and its condition, which ends at ";", a line break or "}". */
const ALLOW = /\ballow\s+([a-z,\s]+?)\s*(?::\s*if\b([^;\n}]*))?\s*(?:;|\n|\}|$)/g;
const WRITES = /\b(write|create|update|delete)\b/;
/** Open: no condition, `true`, or only the date check of Firebase's "test mode". */
function isOpen(condition) {
  const c = (condition ?? "").replace(/\s+/g, " ").trim() || "true";
  return isTrue(c) || /^\(?\s*request\.time\s*<\s*timestamp\.date\([^)]*\)\s*\)?$/.test(c);
}

function firebase(file) {
  const out = [];
  const text = blankComments(file.text); // Firebase rules use // and /* comments, like JavaScript
  const lineAt = lineFinder(text);
  for (const m of text.matchAll(ALLOW)) {
    if (!WRITES.test(m[1]) || !isOpen(m[2])) continue;
    const what = /request\.time/.test(m[2] ?? "") ? 'the "test mode" rule lets anyone change your data until a date' : "the rules let anyone change your data";
    out.push(finding({ check: 4, file: file.path, line: lineAt(m.index), confidence: "sure", what }));
  }
  return out;
}

function realtimeDatabase(file) {
  const out = [];
  file.lines.forEach((line, i) => {
    const m = /"\.write"\s*:\s*(true\b|"true"|"now\s*<\s*\d+")/.exec(line);
    if (!m) return;
    const what = m[1].includes("now") ? 'the "test mode" rule lets anyone change your data until a date' : "the rules let anyone change your data";
    out.push(finding({ check: 4, file: file.path, line: i + 1, confidence: "sure", what }));
  });
  return out;
}

export default {
  check: 4,
  id: "open-database",
  title: "Your database is open to everyone",
  consequence: "Strangers can read or change this data directly, without going through your app.",
  run(project) {
    const out = [];
    out.push(...supabase(project.files.filter((f) => SUPABASE_SQL.test(f.path))));
    for (const file of project.files) {
      if (FIREBASE_RULES.test(file.path)) out.push(...firebase(file));
      else if (DATABASE_RULES.test(file.path)) out.push(...realtimeDatabase(file));
    }
    return out;
  },
};
