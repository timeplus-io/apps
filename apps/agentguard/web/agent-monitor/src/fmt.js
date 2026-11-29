// Formatting helpers shared by the two views. Pure.

export const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const p2 = n => String(n).padStart(2, '0');

/** Seconds as a running timer: 0:07, 6:23, 1:02:09. */
export function mmss(ms) {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return h ? h + ':' + p2(m) + ':' + p2(s % 60) : m + ':' + p2(s % 60);
}

/** A finished duration: 412 ms, 3.2 s, 2 min 5 s, 1 h 4 min. */
export function dur(ms) {
  ms = Math.max(0, Number(ms) || 0);
  if (ms < 1000) return Math.round(ms) + ' ms';
  if (ms < 60000) return (ms / 1000).toFixed(1) + ' s';
  if (ms < 3600000) return Math.floor(ms / 60000) + ' min ' + Math.round(ms % 60000 / 1000) + ' s';
  return Math.floor(ms / 3600000) + ' h ' + Math.round(ms % 3600000 / 60000) + ' min';
}

/** Wall-clock time of an epoch-ms timestamp in the viewer's time zone. */
export function clock(ts, seconds = true) {
  const d = new Date(ts);
  return p2(d.getHours()) + ':' + p2(d.getMinutes()) + (seconds ? ':' + p2(d.getSeconds()) : '');
}

/** Token counts: 380, 41.3k, 520k, 1.2M. */
export function tok(n) {
  n = Number(n) || 0;
  if (n < 1000) return String(Math.round(n));
  if (n < 100000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  if (n < 1000000) return Math.round(n / 1000) + 'k';
  return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
}

export const num = n => Math.round(Number(n) || 0).toLocaleString('en-US');
export const pct = f => (Math.round(Math.max(0, Math.min(1, f)) * 1000) / 10) + '%';
export const short = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

const trim = n => String(Math.round(n * 100) / 100);
/** A length of time as a label: 30 s, 15 min, 6 h. */
export function span(ms) { const s = ms / 1000; return s < 60 ? trim(s) + ' s' : s < 3600 ? trim(s / 60) + ' min' : trim(s / 3600) + ' h'; }
/** Labels of a time axis that ends at "now": [-30 min, -25, -20, ...] for `steps` equal steps over `ms`. */
export function axis(ms, steps) {
  const unit = ms <= 120000 ? [1000, ' s'] : ms <= 10800000 ? [60000, ' min'] : [3600000, ' h'];
  return Array.from({ length: steps }, (_, i) => '−' + trim(ms * (steps - i) / steps / unit[0]) + (i ? '' : unit[1]));
}
/** Date and time, for a moment that is not today's "now". */
export function stamp(ts) { return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ', ' + clock(ts); }
/** Value of a datetime-local input for an epoch-ms timestamp (local time, to the minute). */
export function localInput(ts) { const d = new Date(ts), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; }
