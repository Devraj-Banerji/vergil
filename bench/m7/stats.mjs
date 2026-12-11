// M7's statistics, exactly as frozen before any run (the M7 protocol, kept in the private record):
// - the unit is the case; a model has found (fixed) a case if at least 2 of its 3 runs did (`byCase`);
// - each rate gets a 95% range by Wilson's method over cases (`wilson`);
// - a difference between two models gets a 95% range from a paired bootstrap over cases, 10,000 resamples, a fixed
//   seed (`pairedDiff`);
// - the model rule (`chooseModel`): the best model is the highest rate (Opus included); for Haiku, then Sonnet, take
//   the range of (best - it): top at most the margin (10 points) = proven within the margin, pick the cheapest such;
//   else a range that includes 0 = "can't be told apart", pick the cheaper, marked "not proven"; else worse. Opus is
//   never the default; if neither passes, keep Sonnet with that caveat.
//   node bench/m7/stats.mjs --self-test

export const MARGIN = 0.1;
export const RESAMPLES = 10000;
export const SEED = 20261123;
const Z = 1.959963984540054;

/** Wilson's 95% range for k successes in n: { rate, low, high }. n = 0 gives nulls. */
export function wilson(k, n) {
  if (!n) return { rate: null, low: null, high: null };
  const p = k / n;
  const d = 1 + (Z * Z) / n;
  const mid = (p + (Z * Z) / (2 * n)) / d;
  const half = (Z * Math.sqrt((p * (1 - p)) / n + (Z * Z) / (4 * n * n))) / d;
  return { rate: p, low: Math.max(0, mid - half), high: Math.min(1, mid + half) };
}

/** A small, fixed-seed random number maker (mulberry32), so every bootstrap gives the same answer. */
export function rng(seed = SEED) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Per case: 1 if at least 2 of its runs succeeded (or the only run, if there is one), else 0. `runs`: { case: [bool…] }. */
export function byCase(runs) {
  const out = {};
  for (const [id, list] of Object.entries(runs)) {
    if (!list.length) continue;
    const yes = list.filter(Boolean).length;
    out[id] = list.length === 1 ? (yes ? 1 : 0) : yes >= 2 ? 1 : 0;
  }
  return out;
}

/** Share of cases whose runs all agree (consistency). */
export function consistency(runs) {
  const lists = Object.values(runs).filter((l) => l.length > 1);
  if (!lists.length) return null;
  return lists.filter((l) => l.every((x) => x === l[0])).length / lists.length;
}

/**
 * The 95% range of (rate of a) - (rate of b) over the cases both have, by Newcombe's method for paired rates (1998,
 * method 10), built from Wilson's ranges. Chosen on 2026-11-23, before any run, over the percentile bootstrap first
 * written into the plan: with few cases that differ (4 of 34, all one way) the bootstrap's range left out 0, though an
 * exact test gives p = 0.125. The change is logged in docs/BENCHMARKS.md. `a` and `b`: { case: 0|1 }.
 */
export function pairedDiff(a, b) {
  const ids = Object.keys(a).filter((id) => id in b);
  const n = ids.length;
  if (!n) return { diff: null, low: null, high: null, n: 0 };
  let both = 0;
  let onlyA = 0;
  let onlyB = 0;
  for (const id of ids) {
    if (a[id] && b[id]) both++;
    else if (a[id]) onlyA++;
    else if (b[id]) onlyB++;
  }
  const neither = n - both - onlyA - onlyB;
  const p1 = (both + onlyA) / n;
  const p2 = (both + onlyB) / n;
  const w1 = wilson(both + onlyA, n);
  const w2 = wilson(both + onlyB, n);
  const cross = both * neither - onlyA * onlyB;
  const denom = Math.sqrt((both + onlyA) * (neither + onlyB) * (both + onlyB) * (neither + onlyA));
  // Newcombe's continuity-corrected correlation: shrunk toward 0 when positive.
  const phi = denom === 0 ? 0 : (cross > 0 ? Math.max(cross - n / 2, 0) : cross) / denom;
  const diff = p1 - p2;
  const dl1 = p1 - w1.low;
  const du1 = w1.high - p1;
  const dl2 = p2 - w2.low;
  const du2 = w2.high - p2;
  const low = diff - Math.sqrt(Math.max(0, dl1 * dl1 - 2 * phi * dl1 * du2 + du2 * du2));
  const high = diff + Math.sqrt(Math.max(0, du1 * du1 - 2 * phi * du1 * dl2 + dl2 * dl2));
  return { diff, low: Math.max(-1, low), high: Math.min(1, high), n, discordant: [onlyA, onlyB] };
}

/** The percentile bootstrap first written into the plan, kept only to show why it was replaced (see pairedDiff). */
export function bootstrapDiff(a, b, { resamples = RESAMPLES, seed = SEED } = {}) {
  const ids = Object.keys(a).filter((id) => id in b);
  const n = ids.length;
  if (!n) return { diff: null, low: null, high: null, n: 0 };
  const d = ids.map((id) => a[id] - b[id]);
  const mean = d.reduce((s, x) => s + x, 0) / n;
  const next = rng(seed);
  const means = new Float64Array(resamples);
  for (let r = 0; r < resamples; r++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += d[Math.floor(next() * n)];
    means[r] = s / n;
  }
  means.sort();
  const at = (q) => means[Math.min(resamples - 1, Math.max(0, Math.round(q * (resamples - 1))))];
  return { diff: mean, low: at(0.025), high: at(0.975), n };
}

/**
 * The frozen model rule. `perModel`: { model: { case: 0|1 } } for the same cases; `price`: models from cheapest to
 * dearest (Opus last); `reference`: models that may be best but are never recommended (Opus).
 * Returns { best, pick, proven, verdict per model, why }.
 */
export function chooseModel(perModel, { price, reference = [], margin = MARGIN }) {
  const rate = (m) => {
    const v = Object.values(perModel[m] ?? {});
    return v.length ? v.reduce((s, x) => s + x, 0) / v.length : -1;
  };
  const models = price.filter((m) => perModel[m]);
  const best = [...models].sort((x, y) => rate(y) - rate(x) || price.indexOf(x) - price.indexOf(y))[0];
  const verdicts = {};
  for (const m of models.filter((m) => !reference.includes(m))) {
    if (m === best) {
      verdicts[m] = { verdict: "best", range: null };
      continue;
    }
    const range = pairedDiff(perModel[best], perModel[m]);
    const verdict = range.high <= margin + 1e-12 ? "within" : range.low <= 0 ? "apart-unknown" : "worse";
    verdicts[m] = { verdict, range };
  }
  const candidates = models.filter((m) => !reference.includes(m));
  // Cheapest first, as frozen: the first model that is proven or can't be told apart from the best is the answer. (Until
  // 2026-11-25 a dearer "best" model won over a cheaper one that couldn't be told apart from it: not the frozen rule.)
  for (const m of candidates) {
    const { verdict } = verdicts[m];
    if (verdict === "best") {
      // Highest by its rate alone isn't proof: it's proven only if no other model (Opus included) could be better by
      // more than the margin (M7 code review: Haiku 23 of 29 against Sonnet 22 was marked proven).
      const others = models.filter((x) => x !== m).map((x) => pairedDiff(perModel[x], perModel[m]));
      const proven = others.every((r) => r.high <= margin + 1e-12);
      return { best, pick: m, proven, verdicts, why: proven ? "it has the highest rate, proven within the margin" : "it has the highest rate, but can't be told apart from the others: not proven" };
    }
    if (verdict === "within") return { best, pick: m, proven: true, verdicts, why: `within ${margin * 100} points of ${best}, proven` };
    if (verdict === "apart-unknown") return { best, pick: m, proven: false, verdicts, why: `can't be told apart from ${best}: not proven` };
  }
  const fallback = candidates.includes("claude-sonnet-5-5") ? "claude-sonnet-5-5" : candidates.at(-1);
  return { best, pick: fallback, proven: false, verdicts, why: `neither cheaper model passes against ${best}; kept with that caveat` };
}

function selfTest() {
  const near = (x, y, e = 1e-3) => Math.abs(x - y) < e || (() => { throw new Error(`${x} isn't ${y}`); })();
  // Wilson, against published values: 8 of 10 -> [0.490, 0.943]; 0 of 10 -> [0, 0.278]; 30 of 34 -> [0.733, 0.953].
  let w = wilson(8, 10);
  near(w.low, 0.4902);
  near(w.high, 0.9433);
  w = wilson(0, 10);
  near(w.low, 0);
  near(w.high, 0.2775);
  w = wilson(30, 34);
  near(w.low, 0.7325, 2e-3);
  near(w.high, 0.9532, 2e-3);
  // byCase: 2 of 3 counts, 1 of 3 doesn't.
  const b = byCase({ a: [true, true, false], b: [true, false, false], c: [true] });
  if (b.a !== 1 || b.b !== 0 || b.c !== 1) throw new Error("byCase");
  // Identical models: a difference of 0, with a narrow range around it.
  const same = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, i % 3 ? 1 : 0]));
  const d0 = pairedDiff(same, same);
  near(d0.diff, 0);
  if (!(d0.low <= 0 && d0.high >= 0 && d0.high < 0.1)) throw new Error(`identical: ${JSON.stringify(d0)}`);
  // The case that showed the bootstrap was too narrow: 4 of 34 differ, all one way. Newcombe's range includes 0.
  const one = (k) => Object.fromEntries(Array.from({ length: 34 }, (_, i) => [`c${i}`, i < k ? 1 : 0]));
  const nb = pairedDiff(one(30), { ...one(30), c0: 0, c1: 0, c2: 0, c3: 0 });
  const bs = bootstrapDiff(one(30), { ...one(30), c0: 0, c1: 0, c2: 0, c3: 0 });
  if (!(nb.low <= 0)) throw new Error(`Newcombe should include 0: ${JSON.stringify(nb)}`);
  if (!(bs.low > 0)) throw new Error("the bootstrap's known flaw no longer shows");
  // The rule: Haiku equal to Opus on 34 cases -> Haiku, proven.
  const cases = (ones, n = 34) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${i}`, i < ones ? 1 : 0]));
  const price = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"];
  let r = chooseModel({ "claude-haiku-5-5": cases(30), "claude-sonnet-5-5": cases(30), "claude-opus-5-5": cases(30) }, { price, reference: ["claude-opus-5-5"] });
  if (r.pick !== "claude-haiku-5-5" || !r.proven) throw new Error(`rule 1: ${JSON.stringify(r)}`);
  // Haiku far below (10 of 34 vs 30): worse; Sonnet equal: Sonnet, proven.
  r = chooseModel({ "claude-haiku-5-5": cases(10), "claude-sonnet-5-5": cases(30), "claude-opus-5-5": cases(30) }, { price, reference: ["claude-opus-5-5"] });
  if (r.pick !== "claude-sonnet-5-5" || r.verdicts["claude-haiku-5-5"].verdict !== "worse") throw new Error(`rule 2: ${JSON.stringify(r.verdicts)}`);
  // Haiku 4 cases below on different cases: the range includes 0 but tops 10 points -> not proven, Haiku picked.
  const opus = cases(30);
  const haiku = { ...opus, c0: 0, c1: 0, c2: 0, c3: 0 };
  r = chooseModel({ "claude-haiku-5-5": haiku, "claude-sonnet-5-5": cases(10), "claude-opus-5-5": opus }, { price, reference: ["claude-opus-5-5"] });
  if (r.verdicts["claude-haiku-5-5"].verdict !== "apart-unknown" || r.pick !== "claude-haiku-5-5" || r.proven) throw new Error(`rule 3: ${JSON.stringify(r)}`);
  // Sonnet best, Haiku can't be told apart from it: the cheaper one, not proven.
  r = chooseModel({ "claude-haiku-5-5": haiku, "claude-sonnet-5-5": opus, "claude-opus-5-5": cases(20) }, { price, reference: ["claude-opus-5-5"] });
  if (r.best !== "claude-sonnet-5-5" || r.pick !== "claude-haiku-5-5" || r.proven) throw new Error(`rule 4: ${JSON.stringify(r)}`);
  console.log("stats self-test: ok", JSON.stringify({ haiku: r.verdicts["claude-haiku-5-5"], pick: r.pick, why: r.why }));
}

if (process.argv.includes("--self-test")) selfTest();
