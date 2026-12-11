// The big sample for the speed test: sample E (clean-studio, which has no problems) with its code repeated in
// copies/c1, copies/c2… until it has about 30,000 lines, saved in git. Made in a temporary folder, never
// committed here; delete it with cleanup() from sample.mjs.
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname, relative, sep } from "node:path";
import { materialize, gitIn } from "./sample.mjs";

const CODE = /\.(tsx?|mjs|js|sql)$/;

export function makeBig(lines = 30000) {
  const dir = materialize("clean-studio");
  const code = [];
  (function walk(d) {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (e.name !== ".git") walk(p);
      } else if (CODE.test(e.name)) code.push([relative(dir, p).split(sep).join("/"), readFileSync(p, "utf8")]);
    }
  })(dir);
  let total = code.reduce((n, [, t]) => n + t.split("\n").length, 0);
  let copies = 0;
  while (total < lines) {
    copies++;
    for (const [path, text] of code) {
      const dest = join(dir, "copies", `c${copies}`, path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, text);
      total += text.split("\n").length;
    }
  }
  gitIn(dir, ["add", "-A"]);
  gitIn(dir, ["commit", "-q", "-m", "Many more pages"], "2026-02-02T12:00:00Z");
  return { dir, lines: total, copies, someFile: `copies/c${Math.ceil(copies / 2)}/${code.find(([p]) => /route\.ts$/.test(p))?.[0] ?? code[0][0]}` };
}
