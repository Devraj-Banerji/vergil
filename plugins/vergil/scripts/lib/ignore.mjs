// Reads .gitignore files, for projects that aren't in git (or when git isn't installed). With git, Vergil
// asks git instead (lib/git.mjs), which also knows the user's own exclude settings. This reader covers the
// common rules: comments, "!" to re-include, a leading "/", a trailing "/" for folders, *, ?, ** and [...].

/** Turns one .gitignore line into a rule, or null for blank lines and comments. */
export function parseRule(raw) {
  let line = raw.replace(/\r$/, "");
  if (!line || line.startsWith("#")) return null;
  line = line.replace(/(?<!\\)\s+$/, ""); // trailing spaces don't count unless escaped
  let negate = false;
  if (line.startsWith("!")) {
    negate = true;
    line = line.slice(1);
  } else if (line.startsWith("\\!") || line.startsWith("\\#")) {
    line = line.slice(1);
  }
  let dirOnly = false;
  if (line.endsWith("/")) {
    dirOnly = true;
    line = line.slice(0, -1);
  }
  if (!line) return null;
  // A pattern with a "/" (other than at the end) is matched from the .gitignore's folder; one without
  // is matched against the name at any depth.
  const anchored = line.includes("/");
  if (line.startsWith("/")) line = line.slice(1);
  try {
    return { negate, dirOnly, anchored, re: globToRegExp(line) };
  } catch {
    return null; // a broken pattern, such as "[z-a]": git ignores it too
  }
}

function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        const before = i === 0 || glob[i - 1] === "/";
        const after = glob[i + 2] === "/" || i + 2 === glob.length;
        if (before && after) {
          // "**/" = any folders, "/**" = everything inside
          re += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
          i += glob[i + 2] === "/" ? 2 : 1;
          continue;
        }
      }
      re += "[^/]*";
    } else if (c === "?") {
      re += "[^/]";
    } else if (c === "[") {
      const end = glob.indexOf("]", i + 2);
      if (end === -1) {
        re += "\\[";
      } else {
        let set = glob.slice(i + 1, end).replace(/\\/g, "\\\\");
        if (set.startsWith("!")) set = "^" + set.slice(1);
        re += `[${set}]`;
        i = end;
      }
    } else if (c === "\\" && i + 1 < glob.length) {
      re += glob[++i].replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    } else {
      re += c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    }
  }
  return new RegExp(`^${re}$`);
}

/**
 * Makes a checker for the project's .gitignore files. `files` are the project's text files ({ path, lines }).
 * Returns ignored(path): true when git would leave that file out.
 */
export function gitignoreReader(files) {
  const lists = files
    .filter((f) => f.path === ".gitignore" || f.path.endsWith("/.gitignore"))
    .map((f) => ({ base: f.path.slice(0, -".gitignore".length), rules: f.lines.map(parseRule).filter(Boolean) }))
    .sort((a, b) => a.base.length - b.base.length); // outer folders first, so inner files can override

  function decide(path, isDir) {
    let result = false;
    for (const { base, rules } of lists) {
      if (base && !path.startsWith(base)) continue;
      const rel = path.slice(base.length);
      const name = rel.split("/").pop();
      for (const r of rules) {
        if (r.dirOnly && !isDir) continue;
        if (r.re.test(r.anchored ? rel : name)) result = !r.negate;
      }
    }
    return result;
  }

  return function ignored(path) {
    // A file in an ignored folder is ignored, whatever comes after: git never looks inside that folder.
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) if (decide(parts.slice(0, i).join("/"), true)) return true;
    return decide(path, false);
  };
}
