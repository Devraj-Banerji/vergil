// Check 2: a .env file is saved to git, or isn't excluded from it.
// Only a .env that holds a secret counts: many apps keep only public settings there (Lovable saves its .env
// with just the public Supabase key), and flagging those would be a false alarm.
import { finding, withArticle as a } from "../lib/findings.mjs";
import { isEnvFile } from "../lib/files.mjs";
import { envLineSecret } from "../lib/env.mjs";
import { gitignoreReader } from "../lib/ignore.mjs";

/** A settings file for the app's own tests: .env.test, .env.testing, .env.ci, .env.e2e (and .local after them). */
const TEST_ENV = /^\.env\.(?:test|testing|ci|e2e)(?:\.local)?$/i;
/**
 * A test settings file whose secret is only a guess from its name (SLACK_CLIENT_SECRET=…), or a provider's test-mode
 * key (sk_test_…). A key in a provider's own format (sk-proj-…, ghp_…, AKIA…) is real wherever it is: .env.ci often
 * holds real deploy tokens (M8 security review).
 */
const testSettings = (path, hit) =>
  TEST_ENV.test(path.split("/").pop()) && (/^secret (?:value|setting) for|^secret setting/.test(hit.what) || /_test_/.test(`${hit.value ?? ""} ${hit.evidence ?? ""}`));

/** The first line of a .env file that holds a secret: { line, hit }, or null. */
function firstSecret(file) {
  for (let i = 0; i < file.lines.length; i++) {
    const hit = envLineSecret(file.lines[i], file.path);
    if (hit) return { line: i + 1, hit };
  }
  return null;
}

export default {
  check: 2,
  id: "env-in-git",
  /** In "just these files" mode, this check runs only when a .env file was edited: it reports only those. */
  appliesTo: isEnvFile,
  title: "Your .env file is saved to git, or isn't excluded",
  consequence: "Your keys go wherever your code goes: anyone who gets a copy of the project, on GitHub for example, can use them.",
  consequenceInHistory:
    "These keys are in your project's history. If the project was ever pushed or shared, treat them as public and replace them at the provider: deleting the file isn't enough.",
  run(project) {
    const out = [];
    const git = project.git;
    const inGit = git?.available() ?? false;
    const tracked = inGit ? git.tracked() : null;
    const withSecret = project.files
      .filter((f) => isEnvFile(f.path))
      .map((file) => ({ file, s: firstSecret(file) }))
      .filter((x) => x.s);

    // Ask git which files it would leave out; without git, read the .gitignore files ourselves.
    const ignored = tracked ? git.ignored(withSecret.filter((x) => !tracked.has(x.file.path)).map((x) => x.file.path)) : null;
    const ignoredByFiles = ignored ? null : gitignoreReader(project.files);

    const savedNow = new Set(); // files reported as saved in git now: their history says the same
    for (const { file, s } of withSecret) {
      const at = { check: 2, file: file.path, line: s.line, evidence: s.hit.evidence };
      // Settings for the app's own tests (.env.test, .env.ci) are usually saved on purpose, with made-up values: asked
      // about (M8: Outline's .env.test). A live key there stays "sure" (M8 code review), as does any other .env.
      const sure = testSettings(file.path, s.hit) ? "confirm" : "sure";
      if (tracked?.has(file.path)) {
        savedNow.add(file.path);
        out.push(finding({ ...at, confidence: sure, what: `saved in git, and holds ${a(s.hit.what)}` }));
      } else if (ignored) {
        if (!ignored.has(file.path)) out.push(finding({ ...at, confidence: sure, what: `not excluded from git, and holds ${a(s.hit.what)}` }));
      } else if (!ignoredByFiles(file.path)) {
        // "likely": this reader covers the usual .gitignore rules, but not the user's own git settings.
        out.push(finding({ ...at, confidence: sure === "confirm" ? "confirm" : "likely", what: `not listed in .gitignore, and holds ${a(s.hit.what)}` }));
      }
    }

    // A .env saved in an old commit, even if it was deleted, excluded or emptied later. One finding per file,
    // at the oldest commit that added a secret to it.
    const history = inGit ? git.history() : null;
    if (history) {
      const old = new Map();
      for (const change of history.changes) {
        if (!isEnvFile(change.path) || savedNow.has(change.path)) continue;
        const l = change.lines.find((x) => x.added && envLineSecret(x.text, change.path));
        if (!l) continue;
        const hit = envLineSecret(l.text, change.path);
        old.set(
          change.path,
          finding({ check: 2, file: change.path, line: l.n, commit: change.commit, confidence: testSettings(change.path, hit) ? "confirm" : "sure", what: `saved in an old commit, with ${a(hit.what)}`, evidence: hit.evidence }),
        );
      }
      out.push(...old.values());
    }
    return out;
  },
};
