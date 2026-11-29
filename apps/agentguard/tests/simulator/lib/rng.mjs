// Seeded random numbers, so a run can be repeated. Every session takes its own generator from
// `fork`, so adding a session or a story beat does not change what the other sessions do.

function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export class Rng {
  constructor(seed) { this.seed = typeof seed === 'number' ? seed >>> 0 : hash(String(seed)); this.state = this.seed; }
  /** A generator of its own for `label`, independent of how much this one has been used. */
  fork(label) { return new Rng(hash(this.seed + ':' + label)); }
  /** Uniform in [0, 1). */
  float() {
    let t = (this.state = (this.state + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  /** Integer in [min, max]. */
  int(min, max) { return min + Math.floor(this.float() * (max - min + 1)); }
  chance(p) { return this.float() < p; }
  pick(list) { return list[Math.floor(this.float() * list.length)]; }
  /** A key of `weights` ({ key: weight }), with probability in proportion to its weight. */
  weighted(weights) {
    const entries = Object.entries(weights).filter(([, w]) => w > 0);
    let at = this.float() * entries.reduce((sum, [, w]) => sum + w, 0);
    for (const [key, w] of entries) { if ((at -= w) < 0) return key; }
    return entries[entries.length - 1][0];
  }
  /**
   * A value from a measured distribution, given as quantile points [[p, value], ...] in rising
   * order of p. Between two points the value is interpolated on a log scale, which suits
   * durations and token counts; below the first and above the last point it stays at that point.
   */
  quantile(points) {
    const u = this.float();
    if (u <= points[0][0]) return points[0][1];
    for (let i = 1; i < points.length; i++) {
      const [p1, v1] = points[i];
      if (u > p1) continue;
      const [p0, v0] = points[i - 1];
      const f = (u - p0) / (p1 - p0);
      return v0 > 0 && v1 > 0 ? Math.exp(Math.log(v0) + f * (Math.log(v1) - Math.log(v0))) : v0 + f * (v1 - v0);
    }
    return points[points.length - 1][1];
  }
  string(length, alphabet) { let s = ''; for (let i = 0; i < length; i++) s += alphabet[Math.floor(this.float() * alphabet.length)]; return s; }
  hex(length) { return this.string(length, '0123456789abcdef'); }
  base62(length) { return this.string(length, '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'); }
  uuid() {
    const h = this.hex(32);
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89ab'[this.int(0, 3)]}${h.slice(17, 20)}-${h.slice(20)}`;
  }
}
