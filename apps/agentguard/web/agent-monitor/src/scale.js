// Time axes that can leave out idle stretches (issue #92). Pure.

const MIN_GAP = 30000, SHARE = 0.05, MAX_BREAKS = 12, BREAK_W = 0.04, BREAKS_MAX_W = 0.4;

/**
 * A scale for the range [t0, t1]. `busy` lists the [from, to] stretches where something happened.
 * With `compact`, an idle stretch longer than 30 seconds and than 5% of the time that is kept
 * (the 12 largest at most) is drawn as a narrow break of fixed width; the rest stays to scale.
 * Returns { pos(t) -> 0..1, inv(pos) -> t, breaks: [{ from, to, left, width }], runs: [{ from, to, left, width }] }.
 */
export function timeScale(t0, t1, busy = [], compact = false) {
  const total = Math.max(1, t1 - t0), linear = { pos: t => Math.max(0, Math.min(1, (t - t0) / total)), inv: p => t0 + Math.max(0, Math.min(1, p)) * total, breaks: [], runs: [{ from: t0, to: t1, left: 0, width: 1 }] };
  if (!compact) return linear;
  const pad = Math.max(500, total * 0.002);
  const ivs = busy.map(([a, b]) => [Math.max(t0, a - pad), Math.min(t1, Math.max(a, b) + pad)]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const merged = []; for (const iv of ivs) { const last = merged[merged.length - 1]; if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]); else merged.push([...iv]); }
  if (!merged.length) return linear;
  const gaps = []; let at = t0;
  for (const [a, b] of merged) { if (a > at) gaps.push([at, a]); at = b; }
  if (t1 > at) gaps.push([at, t1]);
  // Start with every pause over 30 seconds cut, then give back the short ones, smallest first,
  // while they are under 5% of what is kept. Judging a pause against the whole range would keep
  // twenty 3-hour pauses in a 4-day session, each of them small against the range.
  const len = g => g[1] - g[0];
  let cut = gaps.filter(g => len(g) > MIN_GAP).sort((x, y) => len(x) - len(y)), kept = total - cut.reduce((a, g) => a + len(g), 0);
  while (cut.length && len(cut[0]) <= kept * SHARE) kept += len(cut.shift());
  while (cut.length > MAX_BREAKS) kept += len(cut.shift()); // the largest ones
  if (!cut.length) return linear;
  cut.sort((x, y) => x[0] - y[0]);
  const bw = Math.min(BREAK_W, BREAKS_MAX_W / cut.length), per = (1 - bw * cut.length) / Math.max(1, kept);
  const pieces = []; let t = t0, left = 0;
  const run = to => { if (to > t) { const width = (to - t) * per; pieces.push({ from: t, to, left, width }); left += width; t = to; } };
  for (const [a, b] of cut) { run(a); pieces.push({ from: a, to: b, left, width: bw, gap: true }); left += bw; t = b; }
  run(t1);
  return {
    pos(x) {
      if (x <= t0) return 0; if (x >= t1) return 1;
      const p = pieces.find(q => x <= q.to) || pieces[pieces.length - 1];
      return Math.min(1, p.left + (x - p.from) / Math.max(1, p.to - p.from) * p.width);
    },
    inv(x) { // the time drawn at position x
      if (x <= 0) return t0; if (x >= 1) return t1;
      const p = pieces.find(q => x <= q.left + q.width) || pieces[pieces.length - 1];
      return p.from + (x - p.left) / p.width * (p.to - p.from);
    },
    breaks: pieces.filter(p => p.gap), runs: pieces.filter(p => !p.gap)
  };
}

const GAP_COL = 0.6, MIN_RUN = 3;
/**
 * Columns of a bucket strip. `total[k]` is the fleet's event count in bucket k. With `compact`,
 * a run of three or more empty buckets becomes one narrow column; the newest bucket always stays.
 * Returns { cols: [{ k } | { gap: true, from, to }], left(k) -> 0..1 (left edge of bucket k; k may be fractional) }.
 */
export function bucketColumns(total, compact = false) {
  const n = total.length, cols = [];
  for (let k = 0; k < n;) {
    let e = k; while (compact && e < n - 1 && !total[e]) e++;
    if (e - k >= MIN_RUN) { cols.push({ gap: true, from: k, to: e - 1 }); k = e; } else { cols.push({ k }); k++; }
  }
  const sum = cols.reduce((a, c) => a + (c.gap ? GAP_COL : 1), 0);
  let x = 0; for (const c of cols) { c.left = x / sum; c.width = (c.gap ? GAP_COL : 1) / sum; x += c.gap ? GAP_COL : 1; }
  return { cols, left(k) {
    if (k <= 0) return 0; if (k >= n) return 1;
    const c = cols.find(q => q.gap ? k < q.to + 1 : k < q.k + 1);
    return c.gap ? c.left + (k - c.from) / (c.to - c.from + 1) * c.width : c.left + (k - c.k) * c.width;
  } };
}
