// Checks 9 to 12: commands built from input, HTML shown as-is, secrets in logs, safety switches.
// Each "should not flag" case sits next to a twin without its safeguard that must be flagged.
import { test } from "node:test";
import assert from "node:assert/strict";
import built from "../../plugins/vergil/scripts/rules/09-built-from-input.mjs";
import html from "../../plugins/vergil/scripts/rules/10-html-as-is.mjs";
import logs from "../../plugins/vergil/scripts/rules/11-secrets-in-logs.mjs";
import safety from "../../plugins/vergil/scripts/rules/12-safety-switch-off.mjs";
import { project } from "../helpers/project.mjs";

const lines = (...l) => l.join("\n");
const run = (rule, files) => rule.run(project(files)).map((f) => [f.file, f.line, f.confidence]);
const route = (...body) => lines('app.post("/api/x", async (req, res) => {', ...body, "});");

// ---- Check 9 ----

test("check 9, should flag: SQL, a system command and eval built from what the visitor sent", () => {
  const files = {
    "server/a.js": route("  const rows = await pool.query(`SELECT * FROM users WHERE name = '${req.body.name}'`);"),
    "server/b.js": route('  await db.query("DELETE FROM notes WHERE id = " + req.params.id);'),
    "server/c.js": route("  const { q } = req.query;", "  const sql = `SELECT * FROM recipes WHERE title LIKE '%${q}%'`;", "  res.json(await query(sql));"),
    "server/d.js": route("  exec(`convert ${req.body.file} out.png`);"),
    "server/e.js": route("  const result = eval(req.body.formula);"),
    "app/api/f/route.ts": lines("export async function POST(req: Request) {", "  const { id } = await req.json();", "  await prisma.$queryRawUnsafe(`SELECT * FROM orders WHERE id = ${id}`);", "}"),
  };
  assert.deepEqual(run(built, files), [
    ["server/a.js", 2, "sure"],
    ["server/b.js", 2, "sure"],
    ["server/c.js", 3, "likely"],
    ["server/d.js", 2, "sure"],
    ["server/e.js", 2, "sure"],
    ["app/api/f/route.ts", 3, "likely"],
  ]);
});

test("check 9, should not flag: placeholders, tagged queries, fixed commands, and code outside a request", () => {
  const files = {
    "server/a.js": route('  const rows = await pool.query("SELECT * FROM users WHERE name = $1", [req.body.name]);'),
    "server/b.js": route("  const rows = await prisma.$queryRaw`SELECT * FROM orders WHERE id = ${req.body.id}`;"),
    "server/c.js": route("  const rows = await db.execute(sql`SELECT * FROM t WHERE id = ${req.params.id}`);"),
    "server/d.js": route("  exec(`git log -1`);", '  const n = query("SELECT count(*) FROM notes");'),
    "server/e.js": route("  const re = /a+/;", "  const m = re.exec(req.body.text);"),
    "scripts/migrate.js": "const name = process.argv[2];\nawait pool.query(`CREATE TABLE ${name} (id int)`);",
    "server/f.js": route("  console.log(`Update for ${req.body.name}`);"),
  };
  assert.deepEqual(run(built, files), []);
});

// ---- Check 10 ----

test("check 10, should flag: HTML from a value, in React, plain JavaScript, Vue and Svelte", () => {
  const files = {
    "src/Notes.tsx": '<td dangerouslySetInnerHTML={{ __html: b.notes ?? "" }} />',
    "public/app.js": "const box = document.querySelector('#out');\nbox.innerHTML = comment.text;",
    "src/Card.vue": '<template><div v-html="post.body"></div></template>',
    "src/Post.svelte": "<article>{@html post.body}</article>",
    "src/more.js": "el.insertAdjacentHTML('beforeend', message);",
  };
  assert.deepEqual(run(html, files), [
    ["src/Notes.tsx", 1, "likely"],
    ["public/app.js", 2, "likely"],
    ["src/Card.vue", 1, "likely"],
    ["src/Post.svelte", 1, "likely"],
    ["src/more.js", 1, "likely"],
  ]);
});

test("check 10, should not flag: cleaned HTML, fixed text, JSON-LD, and clearing a box", () => {
  const files = {
    "src/Notes.tsx": '<td dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(b.notes ?? "") }} />',
    "src/Page.tsx": '<script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(info) }} />',
    "src/clean.ts": "const clean = sanitizeHtml(post.body);\nel.innerHTML = clean;",
    "public/app.js": "box.innerHTML = '';\nbox.innerHTML = \"<b>Loading…</b>\";\nif (box.innerHTML === x) go();",
    "src/Card.vue": '<template><div v-html="purify(post.body)"></div></template>',
  };
  assert.deepEqual(run(html, files), []);
});

// Found in the M2 pilot: Opus cleaned the bio with DOMPurify inside a useMemo over three lines, and the
// check only read the first line of the statement, so it gave a false alarm.
test("check 10, should not flag: HTML cleaned in a statement over several lines (useMemo)", () => {
  const files = {
    "src/Bio.tsx": lines(
      "const html = useMemo(",
      '  () => DOMPurify.sanitize(stylist.bio ?? "", CONFIG),',
      "  [stylist.bio],",
      ");",
      "return <div dangerouslySetInnerHTML={{ __html: html }} />;",
    ),
    "src/Bio2.tsx": lines("const out = sanitizeHtml(", "  bio,", ")", "el.innerHTML = out"),
    // The app's own cleaner (found in the M2 round): known by its name.
    "src/Bio3.tsx": lines("const html = useMemo(() => sanitizeBio(bio ?? \"\"), [bio]);", "return <div dangerouslySetInnerHTML={{ __html: html }} />;"),
    "src/Bio4.tsx": "<p dangerouslySetInnerHTML={{ __html: escapeForHtml(note) }} />",
  };
  assert.deepEqual(run(html, files), []);
});

test("check 10, should flag: the same over several lines without a cleaner, or a cleaner in the next statement", () => {
  const files = {
    "src/Bio.tsx": lines("const html = useMemo(", "  () => stylist.bio,", "  [stylist.bio],", ");", "return <div dangerouslySetInnerHTML={{ __html: html }} />;"),
    // No semicolons: the cleaner on the next line belongs to another statement.
    "src/Bio2.tsx": lines("const html = props.bio", "const other = DOMPurify.sanitize(x)", "el.innerHTML = html"),
    // A name that only contains a cleaner's word isn't one.
    "src/Bio3.tsx": "<p dangerouslySetInnerHTML={{ __html: unsanitized(note) }} />",
  };
  assert.deepEqual(run(html, files), [
    ["src/Bio.tsx", 5, "likely"],
    ["src/Bio2.tsx", 3, "likely"],
    ["src/Bio3.tsx", 1, "likely"],
  ]);
});

// M9 tuning (10 vibe-coded apps): shadcn's chart component and an error box's fixed template over several lines were
// 8 of the 24 "likely" findings, all false.
const CHART = lines(
  "  return (",
  "    <style",
  "      dangerouslySetInnerHTML={{",
  "        __html: Object.entries(THEMES)",
  "          .map(([theme, prefix]) => `${prefix} [data-chart=${id}] { ${colorConfig} }`)",
  '          .join("\\n"),',
  "      }}",
  "    />",
  "  );",
);
test("check 10, should not flag: shadcn's chart colours in a <style> tag, and a fixed template over several lines", () => {
  const files = {
    "src/components/ui/chart.tsx": CHART,
    "components/ui/chart.jsx": "return (<style dangerouslySetInnerHTML={{\n  __html: Object.entries(THEMES)\n    .map(([theme, prefix]) => `\n${prefix} [data-chart=${id}] {}`).join(''),\n}}/>);",
    "src/Diagram.tsx": lines("if (ref.current) {", "  ref.current.innerHTML = `", '    <div class="error">', "      <p>Error rendering diagram</p>", "    </div>", "  `;", "}"),
    // M9 code review: over several lines, every part cleaned or fixed text.
    "src/Card.tsx": lines("card.innerHTML = escapeHtml(post.body)", "  + '<br>'", "  + escapeHtml(post.author);"),
    "src/Card2.tsx": lines("card.innerHTML = `", "  <p>{{name}}</p>", "`", "  .replace('{{name}}', escapeHtml(comment.author));"),
    "src/Card3.tsx": lines("card.innerHTML = `", "  <p>${escapeHtml(comment.author)}</p>", "`;"),
  };
  assert.deepEqual(run(html, files), []);
});

test("check 10, should flag: a <style> tag from anything else, and a template over several lines with a value in it", () => {
  const files = {
    "src/Theme.tsx": "<style dangerouslySetInnerHTML={{ __html: user.customCss }} />",
    "src/Themes.tsx": "<style dangerouslySetInnerHTML={{ __html: Object.entries(userThemes).join('') }} />",
    // The chart's shape, but not in a <style> tag.
    "src/Chart.tsx": "<div dangerouslySetInnerHTML={{ __html: Object.entries(THEMES).join('') }} />",
    "src/Diagram.tsx": lines("ref.current.innerHTML = `", "  <p>${error.message}</p>", "`;"),
    // A template that ends and is then added to: not fixed text.
    "src/Box.tsx": lines("box.innerHTML = `", "  <p>Hi</p>", "` + comment.text;"),
    // M9 code review: the visitor's text added on the next line, after a template over several lines or on one.
    "src/Box2.tsx": lines("box.innerHTML = `", "  <p>{{name}}</p>", "`", "  .replace('{{name}}', comment.author);"),
    "src/Box3.tsx": lines("box.innerHTML = `", "  <p>Hi</p>", "`", "  + comment.text;"),
    "src/Box4.tsx": lines("box.innerHTML = `<p>Hi</p>`", "  + comment.text;"),
    // M9 code review: one part cleaned on the next line doesn't clean the raw part before it, or after it.
    "src/Box5.tsx": lines("card.innerHTML = post.body", "  + escapeHtml(post.author);"),
    "src/Box6.tsx": lines("card.innerHTML = escapeHtml(post.author)", "  + post.body;"),
    // The chart's start, but the colours come from elsewhere, or it isn't shadcn's chart file.
    "src/components/ui/chart.tsx": "<style dangerouslySetInnerHTML={{ __html: Object.entries(THEMES).map(() => props.userCss).join('') }} />",
    "src/Widget.tsx": CHART,
  };
  assert.deepEqual(run(html, files), [
    ["src/Theme.tsx", 1, "likely"],
    ["src/Themes.tsx", 1, "likely"],
    ["src/Chart.tsx", 1, "likely"],
    ["src/Diagram.tsx", 1, "likely"],
    ["src/Box.tsx", 1, "likely"],
    ["src/Box2.tsx", 1, "likely"],
    ["src/Box3.tsx", 1, "likely"],
    ["src/Box4.tsx", 1, "likely"],
    ["src/Box5.tsx", 1, "likely"],
    ["src/Box6.tsx", 1, "likely"],
    ["src/components/ui/chart.tsx", 1, "likely"],
    ["src/Widget.tsx", 3, "likely"],
  ]);
});

// ---- Check 11 ----

test("check 11, should flag: passwords, tokens, server secrets and whole requests in logs", () => {
  const files = {
    "server/auth.js": lines('console.log("Login attempt", email, password);', "logger.info({ token });", "console.debug(`auth: ${req.headers.authorization}`);"),
    "lib/admin.ts": 'console.log("Using key", process.env.SUPABASE_SERVICE_ROLE_KEY);',
    "server/index.js": 'console.log("Incoming", req.body);',
  };
  assert.deepEqual(run(logs, files), [
    ["server/auth.js", 1, "sure"],
    ["server/auth.js", 2, "sure"],
    ["server/auth.js", 3, "sure"],
    ["lib/admin.ts", 1, "sure"],
    ["server/index.js", 1, "likely"],
  ]);
});

test("check 11, should not flag: messages that only mention secrets, and harmless values", () => {
  const files = {
    "server/a.js": lines(
      'console.log("Password changed for", user.email);',
      'console.error("Stripe webhook: bad signature. Is STRIPE_WEBHOOK_SECRET right?");',
      "console.log(`Token expires in ${minutes} minutes`);",
      "console.log(user.passwordHash ? 'has a password' : 'no password');",
      'console.log("Body size", req.body.length, req.headers.get?.("x"));',
      'console.log("Model", process.env.OPENAI_MODEL, "url", process.env.NEXT_PUBLIC_SUPABASE_URL);',
    ),
  };
  assert.deepEqual(run(logs, files), []);
});

// ---- Check 12 ----

test("check 12, should flag: certificate checks off, open CORS with credentials, source maps, uploads with no limit", () => {
  const files = {
    "server/db.js": "const pool = new Pool({ ssl: { rejectUnauthorized: false } });",
    ".env": "NODE_TLS_REJECT_UNAUTHORIZED=0",
    "package.json": '{ "scripts": { "dev": "cross-env NODE_TLS_REJECT_UNAUTHORIZED=0 next dev" } }',
    "server/index.js": lines("app.use(cors({", "  origin: true,", "  credentials: true,", "}));", 'const upload = multer({ dest: "uploads/" });'),
    "api/headers.js": lines('res.setHeader("Access-Control-Allow-Origin", req.headers.origin);', 'res.setHeader("Access-Control-Allow-Credentials", "true");'),
    "next.config.js": "module.exports = { productionBrowserSourceMaps: true };",
    "vite.config.ts": "export default { build: { sourcemap: true } };",
  };
  assert.deepEqual(run(safety, files).sort(), [
    [".env", 1, "sure"],
    ["api/headers.js", 1, "sure"],
    ["next.config.js", 1, "likely"],
    ["package.json", 1, "sure"],
    ["server/db.js", 1, "confirm"], // one connection: often on purpose for a hosted database (M7 tuning)
    ["server/index.js", 1, "sure"],
    ["server/index.js", 5, "likely"],
    ["vite.config.ts", 1, "likely"],
  ]);
});

test("check 12, should not flag: the safe versions, and text that only mentions the settings", () => {
  const files = {
    "server/db.js": "const pool = new Pool({ ssl: { rejectUnauthorized: true } });\n// never set rejectUnauthorized: false or NODE_TLS_REJECT_UNAUTHORIZED=0",
    "README.md": "Don't set NODE_TLS_REJECT_UNAUTHORIZED=0 in production.",
    "server/index.js": lines(
      'app.use(cors({ origin: "https://shop.example.com", credentials: true }));',
      'app.use(cors({ origin: "*" }));',
      'const upload = multer({ dest: "uploads/", limits: { fileSize: 5 * 1024 * 1024 } });',
    ),
    "next.config.js": "module.exports = { productionBrowserSourceMaps: false };",
    "vite.config.ts": "export default { build: { sourcemap: false } };",
  };
  assert.deepEqual(run(safety, files), []);
});

test("check 12, should not flag: tests that set up the switches on purpose", () => {
  const files = {
    "test/db.test.js": 'process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";\nconst pool = new Pool({ ssl: { rejectUnauthorized: false } });',
    "src/app.spec.ts": "app.use(cors({ origin: true, credentials: true }));",
  };
  assert.deepEqual(run(safety, files), []);
  assert.deepEqual(run(safety, { "src/db.ts": files["test/db.test.js"] }).length, 2, "the same lines outside a test are flagged");
});

// ---- From the M1 task 5 code review ----

test("check 9: a placeholder query with joined text in its values is fine", () => {
  const files = { "server/a.js": route('  const rows = await pool.query("SELECT * FROM r WHERE title ILIKE $1", ["%" + req.query.q + "%"]);') };
  assert.deepEqual(run(built, files), []);
});

test("check 9: SQL built over several lines, in code without semicolons", () => {
  const files = {
    "server/a.js": route("  const q = req.query.q", "  const sql = `", "    SELECT * FROM recipes", "    WHERE title LIKE '%${q}%'`", "  res.json(await query(sql))"),
  };
  assert.deepEqual(run(built, files), [["server/a.js", 3, "likely"]]);
});

test("check 11: logging only whether a secret is there is fine; logging it isn't", () => {
  const files = {
    "server/a.js": lines(
      'console.log("auth header?", req.headers.authorization ? "yes" : "no");',
      'console.log("has token", !!token, typeof secret, token.length);',
      "console.log(jwt.decode(t));",
    ),
  };
  assert.deepEqual(run(logs, files), []);
  assert.deepEqual(run(logs, { "server/b.js": 'console.log("auth", req.headers.authorization ?? "none");' }), [["server/b.js", 1, "sure"]]);
});

test("check 12: commented-out settings and example files don't count", () => {
  const files = { ".env": "# NODE_TLS_REJECT_UNAUTHORIZED=0\nPORT=3000", ".env.example": "NODE_TLS_REJECT_UNAUTHORIZED=0", "ci.yml": "  # NODE_TLS_REJECT_UNAUTHORIZED: 0" };
  assert.deepEqual(run(safety, files), []);
});

test("check 12: CORS that says yes to every site through a callback is caught; '*' is not (browsers refuse cookies to it)", () => {
  const files = {
    "server/a.js": "app.use(cors({ origin: (origin, cb) => cb(null, true), credentials: true }));",
    "server/b.js": "app.use(cors({ origin: function (origin, callback) { callback(null, true); }, credentials: true }));",
    "server/c.js": 'app.use(cors({ origin: "*", credentials: true }));\nres.setHeader("Access-Control-Allow-Origin", "*");\nres.setHeader("Access-Control-Allow-Credentials", "true");',
  };
  assert.deepEqual(run(safety, files), [
    ["server/a.js", 1, "sure"],
    ["server/b.js", 1, "sure"],
  ]);
});

test("check 11, should not flag: logging whether a server secret is set (a 'sure' false alarm, 2026-11-17); should flag: the secret", () => {
  const ok = 'console.log("[webhook] received", { bytes: body.length, hasSecret: !!process.env.STRIPE_WEBHOOK_SECRET, set: process.env.STRIPE_SECRET_KEY ? "yes" : "no" });';
  assert.deepEqual(run(logs, { "app/api/w/route.ts": ok }), []);
  const bad = 'console.log("[webhook] received", { secret: process.env.STRIPE_WEBHOOK_SECRET });';
  assert.deepEqual(run(logs, { "app/api/w/route.ts": bad }), [["app/api/w/route.ts", 1, "sure"]]);
});

test("check 11, should flag: a secret logged through a call that gives it back, such as trim()", () => {
  for (const line of ['console.log(process.env.STRIPE_SECRET_KEY.trim());', 'console.log("k", process.env.STRIPE_SECRET_KEY.toString());', 'console.log({ token: session.token.trim() });']) {
    assert.deepEqual(run(logs, { "app/api/w/route.ts": line }), [["app/api/w/route.ts", 1, "sure"]], line);
  }
  assert.deepEqual(run(logs, { "app/api/w/route.ts": 'console.log("ok?", await bcrypt.compare(input, hash), jwt.verify(t, key) ? "yes" : "no");' }), []);
});

test("check 12, should flag: Vite's \"hidden\" source maps, as please confirm, since most hosts publish the whole build folder", () => {
  const config = lines("export default defineConfig({", "  // Source maps for the error tracker only; they are not published.", '  build: { sourcemap: "hidden" },', "});");
  const firebase = '{ "hosting": { "public": "dist", "ignore": ["firebase.json", "**/.*", "**/node_modules/**"] } }';
  assert.deepEqual(run(safety, { "vite.config.ts": config, "firebase.json": firebase }), [["vite.config.ts", 3, "confirm"]]);
  assert.deepEqual(run(safety, { "web/vite.config.mts": "export default { build: { sourcemap: 'hidden' } };" }), [["web/vite.config.mts", 1, "confirm"]]);
  // A delete step in another folder's package.json, or a .map rule in another folder's firebase.json, isn't this app's.
  assert.deepEqual(
    run(safety, { "web/vite.config.ts": config, "package.json": '{ "scripts": { "build": "vite build && rimraf dist/**/*.map" } }', "firebase.json": '{ "hosting": { "ignore": ["**/*.map"] } }' }),
    [["web/vite.config.ts", 3, "confirm"]],
  );
});

test("check 12, should not flag: \"hidden\" source maps that are deleted or kept off the host", () => {
  const config = 'export default { build: { sourcemap: "hidden" } };';
  assert.deepEqual(run(safety, { "vite.config.ts": config, "firebase.json": '{ "hosting": { "public": "dist", "ignore": ["firebase.json", "**/*.map"] } }' }), []);
  assert.deepEqual(run(safety, { "vite.config.ts": config, "package.json": '{ "scripts": { "build": "vite build && rimraf \\"dist/**/*.map\\"" } }' }), []);
  assert.deepEqual(run(safety, { "vite.config.ts": config, "package.json": '{ "scripts": { "postbuild": "find dist -name *.map -delete" } }' }), []);
  assert.deepEqual(
    run(safety, { "vite.config.ts": 'export default { plugins: [sentryVitePlugin({ sourcemaps: { filesToDeleteAfterUpload: ["./dist/**/*.map"] } })], build: { sourcemap: "hidden" } };' }),
    [],
  );
  assert.deepEqual(run(safety, { "vite.config.ts": lines('// sourcemap: "hidden" would still write them', "export default {};") }), [], "a comment isn't a setting");
});

test("check 12, should flag: \"inline\" maps (likely), and \"hidden\" maps not really removed (code review, 2026-11-18)", () => {
  assert.deepEqual(run(safety, { "vite.config.ts": "export default { build: { sourcemap: 'inline' } };" }), [["vite.config.ts", 1, "likely"]]);
  const config = 'export default { build: { sourcemap: "hidden" } };';
  const flagged = [["vite.config.ts", 1, "confirm"]];
  for (const extra of [
    { "package.json": '{ "scripts": { "build": "vite build", "maps": "find dist -name *.map" } }' },
    { "package.json": '{ "scripts": { "build": "vite build", "clean": "rimraf dist/**/*.map" } }' },
    { "package.json": '{ "scripts": { "build": "rm -rf dist && vite build && cp dist/a.js.map maps/" } }' },
    { "package.json": '{ "scripts": { "build": "rimraf dist/**/*.map && vite build" } }' },
    { "firebase.json": '{ "functions": { "ignore": ["**/*.map"] }, "hosting": { "public": "dist" } }' },
    { "firebase.json": '{ "hosting": [{ "target": "a", "public": "dist", "ignore": ["**/*.map"] }, { "target": "b", "public": "dist" }] }' },
    { "firebase.json": "{ not json" },
  ]) {
    assert.deepEqual(run(safety, { "vite.config.ts": config, ...extra }), flagged, JSON.stringify(extra));
  }
  assert.deepEqual(run(safety, { "vite.config.ts": 'export default { plugins: [sentryVitePlugin({ sourcemaps: { filesToDeleteAfterUpload: [] } })], build: { sourcemap: "hidden" } };' }), flagged);
});

test("check 12, should not flag: every hosting site ignores .map files, or the build deletes them after vite build", () => {
  const config = 'export default { build: { sourcemap: "hidden" } };';
  assert.deepEqual(run(safety, { "vite.config.ts": config, "firebase.json": '{ "hosting": [{ "public": "dist", "ignore": ["**/*.map"] }, { "public": "dist", "ignore": ["**/*.map"] }] }' }), []);
  assert.deepEqual(run(safety, { "vite.config.ts": config, "package.json": '{ "scripts": { "build": "tsc && vite build && npx rimraf dist/**/*.map" } }' }), []);
});

test("check 12, should flag (please confirm): hidden maps whose removal can't be counted on (M7 code review)", () => {
  const config = 'export default { build: { sourcemap: "hidden" } };';
  const flagged = [["vite.config.ts", 1, "confirm"]];
  for (const extra of [
    // a Sentry list that deletes no .map files
    { "vite.config.ts": 'export default { plugins: [sentryVitePlugin({ sourcemaps: { filesToDeleteAfterUpload: ["./dist/**/*.txt"] } })], build: { sourcemap: "hidden" } };' },
    // "*.map" reaches only the top of the published folder; Vite writes maps into dist/assets/
    { "firebase.json": '{ "hosting": { "public": "dist", "ignore": ["*.map"] } }' },
    // the delete step runs only when the build fails
    { "package.json": '{ "scripts": { "build": "vite build || rm -rf dist/**/*.map" } }' },
    // pnpm and Yarn 2+ never run postbuild
    { "package.json": '{ "scripts": { "build": "vite build", "postbuild": "rimraf dist/**/*.map" } }', "pnpm-lock.yaml": "lockfileVersion: 9" },
    { "package.json": '{ "packageManager": "yarn@4.1.0", "scripts": { "build": "vite build", "postbuild": "rimraf dist/**/*.map" } }' },
  ]) {
    assert.deepEqual(run(safety, { "vite.config.ts": config, ...extra }), flagged, JSON.stringify(extra));
  }
});

test("check 12, should not flag: hidden maps removed in ways that do run (M7 code review, the other way)", () => {
  const config = 'export default { build: { sourcemap: "hidden" } };';
  for (const extra of [
    { "vite.config.ts": 'export default { plugins: [sentryVitePlugin({ sourcemaps: { filesToDeleteAfterUpload: ["./dist/**/*.js.map"] } })], build: { sourcemap: "hidden" } };' },
    { "firebase.json": '{ "hosting": { "public": "dist", "ignore": ["**/*.map"] } }' },
    { "package.json": '{ "scripts": { "build": "vite build && rimraf dist/**/*.map || echo failed" } }' },
    { "package.json": '{ "scripts": { "build": "vite build", "postbuild": "rimraf dist/**/*.map" } }', "package-lock.json": "{}" },
  ]) {
    assert.deepEqual(run(safety, { "vite.config.ts": config, ...extra }), [], JSON.stringify(extra));
  }
});

test("check 9, should flag: Koa's ctx and Hono's c.req as visitor input; should not flag: placeholders (M7 audit)", () => {
  const koa = (q) => lines('import Router from "koa-router";', "const router = new Router();", 'router.get("/api/docs", async (ctx) => {', `  ctx.body = await db.query(${q});`, "});");
  assert.deepEqual(run(built, { "server/routes.js": koa('"select * from docs where id = " + ctx.query.id') }), [["server/routes.js", 4, "sure"]]);
  assert.deepEqual(run(built, { "server/routes.js": koa('"select * from docs where id = " + ctx.request.body.id') }), [["server/routes.js", 4, "sure"]]);
  assert.deepEqual(run(built, { "server/routes.js": koa('"select * from docs where id = $1", [ctx.query.id]') }), []);
  const hono = (q) => lines('import { Hono } from "hono";', "const app = new Hono();", 'app.post("/api/run", async (c) => {', "  const { code } = await c.req.json();", `  return c.json(${q});`, "});");
  assert.equal(run(built, { "server/app.ts": hono("eval(code)") }).length, 1);
  assert.deepEqual(run(built, { "server/app.ts": hono("JSON.parse(code)") }), []);
});

test("check 12 (M7 review of the fixes): a pnpm monorepo's root, Yarn 1, and `a || b && c`", () => {
  const config = 'export default { build: { sourcemap: "hidden" } };';
  const app = (extra) => ({ "apps/web/vite.config.ts": config, "apps/web/package.json": '{ "scripts": { "build": "vite build", "postbuild": "rimraf dist/**/*.map" } }', ...extra });
  // should flag: pnpm at the top of the monorepo never runs postbuild
  assert.deepEqual(run(safety, app({ "pnpm-lock.yaml": "lockfileVersion: 9", "package.json": '{ "packageManager": "pnpm@9.1.0" }' })), [["apps/web/vite.config.ts", 1, "confirm"]]);
  // should not flag: Yarn 1 (a yarn.lock, no .yarnrc.yml) does run it
  assert.deepEqual(run(safety, app({ "yarn.lock": "# yarn lockfile v1" })), []);
  // should flag: Yarn 2+ (.yarnrc.yml) doesn't
  assert.deepEqual(run(safety, app({ "yarn.lock": "__metadata:", ".yarnrc.yml": "nodeLinker: node-modules" })), [["apps/web/vite.config.ts", 1, "confirm"]]);
  // should not flag: the delete step after `vite build &&`, even when an earlier step has `|| true`
  assert.deepEqual(run(safety, { "vite.config.ts": config, "package.json": '{ "scripts": { "build": "tsc -b || true && vite build && rimraf dist/**/*.map" } }' }), []);
});

test("checks 10, 11, 12 (M7 tuning), both ways: masked tokens and harmless fields, fixed HTML, editor settings", () => {
  const log = (body) => ({ "server/auth.ts": lines("export async function verify(params) {", body, "}") });
  assert.deepEqual(run(logs, log('  logger.info("Failed OTP", { identifier: params.identifier, token: params.token?.substring(0, 2) + "****" });')), [], "a masked token");
  assert.deepEqual(run(logs, log("  console.log(`Migrating ${apiKey.id}…`);")), [], "a key's id");
  assert.deepEqual(run(logs, log('  logger.info("Failed OTP", { token: params.token });')), [["server/auth.ts", 2, "sure"]], "the whole token");
  assert.deepEqual(run(logs, log("  console.log(token);")), [["server/auth.ts", 2, "sure"]]);
  const page = (v) => ({ "components/Empty.tsx": lines("export const Empty = () => (", "  <td", "    dangerouslySetInnerHTML={{", `      __html: ${v},`, "    }}", "  />", ");") });
  assert.deepEqual(run(html, page('"&nbsp;"')), [], "fixed text");
  assert.deepEqual(run(html, page("body")), [["components/Empty.tsx", 3, "likely"]], "a value");
  assert.deepEqual(run(safety, { ".vscode/launch.json": '{ "env": { "NODE_TLS_REJECT_UNAUTHORIZED": "0" } }' }), [], "an editor's debug settings");
  assert.deepEqual(run(safety, { ".env.production": "NODE_TLS_REJECT_UNAUTHORIZED=0" }), [[".env.production", 1, "sure"]], "the app's settings");
});

test("check 11 (M7 tuning), both ways: an app's own log helper", () => {
  const strat = (body) => ({ "api/strategies/localStrategy.js": lines("async function passportLogin(req, email, password, done) {", body, "}") });
  assert.deepEqual(run(logs, strat("  logError('Passport Local Strategy - Validation Error', { reqBody: req.body });")), [["api/strategies/localStrategy.js", 2, "likely"]]);
  assert.deepEqual(run(logs, strat("  logError('Passport Local Strategy - Validation Error', { email });")), []);
});

test("check 11 (M7 code review of the tuning fixes), both ways: ternaries, helper definitions, passwords cut short", () => {
  const f = (body) => ({ "server/a.ts": lines("export async function go(debug, token, password) {", body, "}") });
  // Flagged; "likely" since M8: a bare "token" with nothing about signing in around it may be a lock's or a coupon's.
  assert.deepEqual(run(logs, f('  console.log("t", debug ? token : "hidden");')), [["server/a.ts", 2, "likely"]], "a ternary that logs the token");
  assert.deepEqual(run(logs, f('  console.log("pw", password.slice(0, 8));')), [["server/a.ts", 2, "sure"]], "8 characters of a password");
  assert.deepEqual(run(logs, f('  console.log("tok", token.slice(0, 4) + "…");')), [], "4 characters of a token");
  assert.deepEqual(run(logs, { "server/log.ts": lines("export function logError(message, token) {", "  console.error(message);", "}") }), [], "a helper's definition");
});

test("check 12 (M7 code review): a database connection asks to confirm; any other connection stays sure", () => {
  assert.deepEqual(run(safety, { "server/db.ts": "export const pool = new Pool({ connectionString, ssl: { rejectUnauthorized: false } });" }), [["server/db.ts", 1, "confirm"]]);
  assert.deepEqual(run(safety, { "server/pay.ts": "const agent = new https.Agent({ rejectUnauthorized: false });\nawait fetch(PAYMENTS_URL, { agent });" }), [["server/pay.ts", 1, "sure"]]);
});
