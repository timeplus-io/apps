// Small DOM helpers. Every setter writes only when the value changed, so a render pass
// that changes nothing touches nothing, and a control is never replaced under the pointer.

export const $ = id => document.getElementById(id);
export function txt(el, s) { s = String(s); if (el._t !== s) { el._t = s; el.textContent = s; } }
export function attr(el, k, v) { v = String(v); if (el.getAttribute(k) !== v) el.setAttribute(k, v); }
export function cls(el, name, on) { if (el.classList.contains(name) !== !!on) el.classList.toggle(name, !!on); }
export function sty(el, k, v) { const c = el._s || (el._s = {}); if (c[k] !== v) { c[k] = v; el.style.setProperty(k, v); } }

/** Replace an element's content when it changed. A focused child with `data-f` keeps the focus. */
export function html(el, s) {
  if (el._h === s) return;
  const a = document.activeElement, f = a && a !== el && el.contains(a) ? a.getAttribute('data-f') : null;
  el._h = s; el.innerHTML = s;
  if (f) { const n = el.querySelector('[data-f="' + f + '"]'); if (n) n.focus(); }
}

/**
 * Keep `parent`'s children in step with `items`, one element per key, in order.
 * `make(item)` builds an element once; `update(el, item)` refreshes it on every pass.
 * A child marked `_aside` is not one of the items (the live trace under a lane, #169): it is stepped
 * over and stays where it was put, so it is not moved on every pass.
 */
export function keyed(parent, items, keyOf, make, update) {
  const old = parent._k || new Map(), next = new Map();
  const skip = n => { while (n && n._aside) n = n.nextElementSibling; return n; };
  let at = skip(parent.firstElementChild);
  for (const it of items) {
    const k = keyOf(it); let el = old.get(k);
    if (!el) el = make(it);
    update(el, it); next.set(k, el);
    if (at === el) at = skip(el.nextElementSibling); else parent.insertBefore(el, at);
  }
  for (const [k, el] of old) if (!next.has(k)) el.remove();
  parent._k = next;
}

/** Element from an HTML string (one root). */
export function el(markup) { const t = document.createElement('template'); t.innerHTML = markup.trim(); return t.content.firstElementChild; }

export const CHEV = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';

/** Put `text` on the clipboard. The frame may not have clipboard permission: then copy through a selection. */
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch { /* nothing more to try */ } ta.remove();
  }
}
