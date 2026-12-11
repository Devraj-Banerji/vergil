// Small made-up projects for rule tests: files as text, and a stand-in for the git module.

/** A project from { path: text }. `unread` lists files that are there but weren't read (too big, binary). */
export function project(files, git = noGit(), unread = []) {
  return {
    files: Object.entries(files).map(([path, text]) => ({ path, text, lines: text.split("\n") })),
    paths: [...Object.keys(files), ...unread].sort(),
    git,
  };
}

/** A project that isn't in git. */
export function noGit() {
  return { notes: [], available: () => false, tracked: () => null, ignored: () => null, history: () => null };
}

/**
 * A project in git. `tracked`: saved paths; `ignored`: paths git leaves out; `commits`: oldest first, each
 * { id, files: { path: text } } with every line of the text counted as added.
 */
export function fakeGit({ tracked = [], ignored = [], commits = [] } = {}) {
  const changes = [];
  for (const c of [...commits].reverse()) {
    for (const [path, text] of Object.entries(c.files)) {
      changes.push({ commit: c.id, path, lines: text.split("\n").map((t, i) => ({ n: i + 1, text: t, added: true })) });
    }
  }
  return {
    notes: [],
    available: () => true,
    tracked: () => new Set(tracked),
    ignored: (paths) => new Set(paths.filter((p) => ignored.includes(p))),
    history: () => ({ changes, partial: false }),
  };
}
