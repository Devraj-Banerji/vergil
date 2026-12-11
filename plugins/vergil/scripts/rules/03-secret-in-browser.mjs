// Check 3: a secret key reaches visitors' browsers.
// A setting reaches the browser in three ways, and each is looked for:
// - its name has a browser prefix (VITE_, NEXT_PUBLIC_…), in a .env file or where the code reads it;
// - the Vite settings copy every setting into the browser code (`define: { "process.env": process.env }`);
// - the Next.js settings copy it in by name (`env: { STRIPE_SECRET_KEY: … }` in next.config).
// A setting without a browser prefix is never sent to the browser: reading it there just gives nothing.
// Secrets written straight into the code are check 1's.
import { finding, withArticle } from "../lib/findings.mjs";
import { isEnvFile, isExampleFile } from "../lib/files.mjs";
import { envLineSecret, parseEnvLine, browserPrefix, serverOnlyName } from "../lib/env.mjs";
import { isPlaceholder } from "../lib/secrets.mjs";
import { TEST_FILE } from "../lib/routes.mjs";

const CODE_FILE = /\.(m?[jt]sx?|c[jt]s|vue|svelte|astro|html?)$/i;
const ENV_READ = /\b(?:process\.env|import\.meta\.env)(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*["'`]([A-Za-z_][A-Za-z0-9_]*)["'`]\s*\])/g;
const VITE_CONFIG = /(^|\/)vite\.config\.[cm]?[jt]s$/;
const NEXT_CONFIG = /(^|\/)next\.config\.[cm]?[jt]s$/;
/** `"process.env": process.env` (or JSON.stringify of it, or of everything loadEnv read). */
const DEFINE_ALL = /["']process\.env["']\s*:\s*(?:JSON\.stringify\(\s*)?(process\.env|env)\b\s*\)?\s*(?:,|\}|$)/;
/** loadEnv(mode, folder, "") reads every setting, not only the VITE_ ones. */
const LOAD_ALL = /\bloadEnv\(.*,\s*(["'`])\1\s*\)/;
/** Next.js settings blocks whose values are copied into the browser code. */
const NEXT_EXPOSE = /\b(env|publicRuntimeConfig)\s*:\s*\{/g;

/** The text of the {…} block that starts at `open` (the index of its "{"). */
function block(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return text.slice(open, i + 1);
  }
  return text.slice(open);
}

const lineAt = (text, index) => text.slice(0, index).split("\n").length;

export default {
  check: 3,
  id: "secret-in-browser",
  title: "A secret key reaches visitors' browsers",
  consequence: "Every visitor's browser gets a copy of this key, so anyone can take it from your site and use it.",
  run(project) {
    const out = [];
    const checkedNames = new Set(); // browser settings whose value was seen in a .env file

    for (const file of project.files) {
      if (!isEnvFile(file.path)) continue;
      file.lines.forEach((line, i) => {
        const entry = parseEnvLine(line);
        if (!entry || !browserPrefix(entry.name)) return;
        if (entry.value && !isPlaceholder(entry.value)) checkedNames.add(entry.name);
        const hit = envLineSecret(line, file.path);
        if (!hit) return;
        const what = hit.confidence === "sure" ? `"${entry.name}" holds ${withArticle(hit.what)}` : `"${entry.name}" looks like a secret setting`;
        out.push(finding({ check: 3, file: file.path, line: i + 1, confidence: hit.confidence, what, evidence: hit.evidence }));
      });
    }

    const reported = new Set();
    for (const file of project.files) {
      if (isEnvFile(file.path) || isExampleFile(file.path) || TEST_FILE.test(file.path)) continue;
      if (CODE_FILE.test(file.path)) {
        file.lines.forEach((line, i) => {
          for (const m of line.matchAll(ENV_READ)) {
            const name = m[1] ?? m[2];
            const prefix = browserPrefix(name);
            if (!prefix || checkedNames.has(name) || reported.has(name) || !serverOnlyName(name.slice(prefix.length))) continue;
            reported.add(name); // once per name, where it's first read
            out.push(finding({ check: 3, file: file.path, line: i + 1, confidence: "likely", what: `"${name}" is a secret setting with a browser prefix` }));
          }
        });
      }
      if (VITE_CONFIG.test(file.path)) {
        file.lines.forEach((line, i) => {
          const m = DEFINE_ALL.exec(line);
          if (m && (m[1] === "process.env" || LOAD_ALL.test(file.text))) {
            out.push(finding({ check: 3, file: file.path, line: i + 1, confidence: "sure", what: "the Vite settings copy every setting, secret keys too, into the browser code" }));
          }
        });
      }
      if (NEXT_CONFIG.test(file.path)) {
        for (const m of file.text.matchAll(NEXT_EXPOSE)) {
          const open = m.index + m[0].length - 1;
          const body = block(file.text, open);
          // Keys only: a name right after "{" or "," (so "a ? process.env.X : y" isn't taken for one).
          for (const k of body.matchAll(/(?<=[{,]\s*)["']?([A-Z][A-Z0-9_]*)["']?\s*:/g)) {
            const name = k[1];
            if (!serverOnlyName(name.slice(browserPrefix(name).length))) continue;
            out.push(finding({ check: 3, file: file.path, line: lineAt(file.text, open + k.index), confidence: "sure", what: `"${name}" is copied into the browser code by the Next.js "${m[1]}" setting` }));
          }
        }
      }
    }
    return out;
  },
};
