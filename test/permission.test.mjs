// M7, part B: nothing leaves the computer, and nothing is written outside .vergil/, proven by running every command of
// the checker and the safety net under Node's own permission model: files may be read, written only in the project's
// .vergil folder, no network, and child programs allowed (git is needed). The controls show the model really blocks a
// network call and a write elsewhere, so a pass means something. Not covered, and said in the README: git, once
// started, isn't bound by Node's permissions (it runs read-only, with fixed arguments), and find --run and launch
// --audit start npm after the user's yes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { materialize, cleanup, HERMETIC_GIT } from "./helpers/sample.mjs";

const SCRIPTS = fileURLToPath(new URL("../plugins/vergil/scripts/", import.meta.url));
const HAS_NET_PERMISSION = /--allow-net/.test(spawnSync(process.execPath, ["--help"], { encoding: "utf8" }).stdout);

test("no network and no writes outside .vergil/, under Node's permission model (every command, and two controls)", { skip: !HAS_NET_PERMISSION && "this Node has no network permission" }, () => {
  const dir = materialize("craft-shop");
  const scratch = mkdtempSync(join(tmpdir(), "vergil-perm-"));
  try {
    // The sample comes as a git repo with its history, so git really runs.
    writeFileSync(join(dir, "lib", "extra.ts"), "export const x = 1;\n");
    const perm = ["--permission", "--allow-fs-read=*", `--allow-fs-write=${join(dir, ".vergil")}`, `--allow-fs-write=${join(dir, ".vergil", "*")}`, "--allow-child-process"];
    const env = { ...process.env, ...HERMETIC_GIT, CLAUDE_PROJECT_DIR: dir };
    const run = (args, input) => spawnSync(process.execPath, [...perm, ...args], { cwd: dir, env, input, encoding: "utf8", timeout: 120000 });
    const denied = (r) => /ERR_ACCESS_DENIED/.test(r.stdout + r.stderr);

    // Controls: the same flags refuse a network call and a write outside .vergil/.
    writeFileSync(join(scratch, "net.mjs"), 'import("node:net").then((n) => { try { n.connect(9, "127.0.0.1").on("error", (e) => console.log(e.code)); } catch (e) { console.log(e.code); } });\n');
    writeFileSync(join(scratch, "write.mjs"), `import { writeFileSync } from "node:fs";\ntry { writeFileSync(${JSON.stringify(join(dir, "x.txt"))}, "x"); console.log("wrote"); } catch (e) { console.log(e.code); }\n`);
    assert.ok(denied(run([join(scratch, "net.mjs")])), "control: the network is refused");
    assert.ok(denied(run([join(scratch, "write.mjs")])), "control: a write outside .vergil is refused");

    const ev = (f) => JSON.stringify({ session_id: "s", cwd: dir, tool_input: { file_path: join(dir, f) } });
    const commands = [
      [["hook.mjs", "session-start"], JSON.stringify({ session_id: "s", cwd: dir })],
      [["hook.mjs", "after-edit"], ev("lib/stripe.ts")],
      [["hook.mjs", "after-edit"], ev("lib/extra.ts")],
      [["vergil.mjs", "check"]],
      [["vergil.mjs", "check", "--json"]],
      [["vergil.mjs", "launch"]],
      [["vergil.mjs", "quiet"]],
    ];
    for (const [[script, ...args], input] of commands) {
      const r = run([join(SCRIPTS, script), ...args], input);
      assert.ok(!denied(r), `${script} ${args.join(" ")} needed a permission it shouldn't: ${(r.stdout + r.stderr).slice(0, 300)}`);
      assert.ok(r.status === 0 || r.status === 1, `${script} ${args.join(" ")} exited ${r.status}: ${r.stderr.slice(0, 300)}`);
    }
    assert.deepEqual(readdirSync(join(dir, ".vergil")).sort(), [".gitignore", "state.json"], "only Vergil's records were written");
  } finally {
    cleanup(dir);
    rmSync(scratch, { recursive: true, force: true });
  }
});
