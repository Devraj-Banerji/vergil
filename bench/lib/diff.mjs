// The line compare the benchmark uses to turn a case's before and after into a patch, and to score answers. It was
// part of the plugin's /vergil:find module until 0.0.8 (decision 19); kept here, word for word, for bench/ only.

/** Past this many removed and added lines in one file, the changed middle is shown as one replaced block. */
const MAX_EDITS = 2000;
/** Lines shown around each change. */
const CONTEXT = 2;

/**
 * The changes between two versions of a file, as hunks with `context` lines around each:
 * [{ lines: [{ mark: " " | "-" | "+", n, text }] }]. `n` is the line number in the new file for " " and "+",
 * in the old file for "-".
 */
export function diffLines(a, b, context = CONTEXT) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  if (start === endA && start === endB) return [];
  const A = a.slice(start, endA);
  const B = b.slice(start, endB);
  let middle = A.length && B.length ? myers(A, B) : null;
  if (!middle) {
    // One side empty, or too many changes to pair up: the middle is one replaced block.
    middle = [];
    for (let i = 0; i < A.length; i++) middle.push(["-", i, 0]);
    for (let j = 0; j < B.length; j++) middle.push(["+", A.length, j]);
  }
  // Every line in order, as [mark, old index, new index], with the unchanged lines around the middle.
  const ops = [];
  for (let k = Math.max(0, start - context); k < start; k++) ops.push([" ", k, k]);
  for (const [mark, i, j] of middle) ops.push([mark, start + i, start + j]);
  for (let k = 0; k < context && endA + k < a.length; k++) ops.push([" ", endA + k, endB + k]);

  // Changes closer than 2 × context unchanged lines share a hunk; each hunk has `context` lines around it.
  const changed = ops.flatMap(([mark], k) => (mark === " " ? [] : [k]));
  const spans = [];
  for (const k of changed) {
    const last = spans.at(-1);
    if (last && k - last[1] <= 2 * context + 1) last[1] = k;
    else spans.push([k, k]);
  }
  return spans.map(([from, to]) => ({
    lines: ops.slice(Math.max(0, from - context), Math.min(ops.length, to + context + 1)).map((op) => line(op, a, b)),
  }));
}
/**
 * Myers' line compare (the method git uses): the fewest removed and added lines that turn A into B, as
 * [mark, index in A, index in B], removed lines first in each changed run. Its work grows with the number of
 * changes, not the file's size; past MAX_EDITS changes it gives up (null).
 */
function myers(A, B) {
  const N = A.length;
  const M = B.length;
  const trace = []; // trace[d][k + d] = the furthest x reached on diagonal k with d changes
  const far = (d, k) => trace[d][k + d];
  let end = -1;
  for (let d = 0; d <= Math.min(MAX_EDITS, N + M) && end < 0; d++) {
    const cur = new Int32Array(2 * d + 1);
    trace.push(cur);
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (d === 0) x = 0;
      else if (k === -d || (k !== d && far(d - 1, k - 1) < far(d - 1, k + 1))) x = far(d - 1, k + 1); // a line added
      else x = far(d - 1, k - 1) + 1; // a line removed
      let y = x - k;
      while (x < N && y < M && A[x] === B[y]) {
        x++;
        y++;
      }
      cur[k + d] = x;
      if (x >= N && y >= M) {
        end = d;
        break;
      }
    }
  }
  if (end < 0) return null;
  const ops = [];
  let x = N;
  let y = M;
  for (let d = end; d > 0; d--) {
    const k = x - y;
    const prevK = k === -d || (k !== d && far(d - 1, k - 1) < far(d - 1, k + 1)) ? k + 1 : k - 1;
    const px = far(d - 1, prevK);
    const py = px - prevK;
    while (x > px && y > py) ops.push([" ", --x, --y]);
    if (x === px) ops.push(["+", x, --y]);
    else ops.push(["-", --x, y]);
    x = px;
    y = py;
  }
  while (x > 0 && y > 0) ops.push([" ", --x, --y]);
  ops.reverse();
  // Removed lines before added ones in each changed run, as people read a change.
  const out = [];
  for (let i = 0; i < ops.length; ) {
    if (ops[i][0] === " ") {
      out.push(ops[i++]);
      continue;
    }
    const run = [];
    while (i < ops.length && ops[i][0] !== " ") run.push(ops[i++]);
    out.push(...run.filter((o) => o[0] === "-"), ...run.filter((o) => o[0] === "+"));
  }
  return out;
}

const line = ([mark, i, j], a, b) => (mark === "-" ? { mark, n: i + 1, text: a[i] } : { mark, n: j + 1, text: b[j] });
