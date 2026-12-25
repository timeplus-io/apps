// Puts new HTML into an element and keeps the parts that are the same: the box somebody is typing in keeps its caret, its
// undo and an unfinished composition, a list or a menu that is open stays open. The page is drawn after every change and
// every read (timeplus-io/apps#217). An element is the same when its tag and its id, control or first class are.
const key = n => n.nodeType !== 1 ? '#' + n.nodeType : [n.tagName, n.id || (n.dataset.fw !== undefined ? `${n.dataset.fw}|${n.dataset.id}` : n.dataset.fwin !== undefined ? `${n.dataset.fwin}|${n.dataset.id}` : n.classList[0] || '')].join(' ');

function same(old, now) {
  if (old.nodeType !== 1) { if (old.data !== now.data) old.data = now.data; return; }
  for (const a of [...old.attributes]) if (!now.hasAttribute(a.name) && !(a.name === 'open' && old.tagName === 'DETAILS')) old.removeAttribute(a.name);
  for (const a of now.attributes) if (old.getAttribute(a.name) !== a.value) old.setAttribute(a.name, a.value);
  if (old.tagName === 'TEXTAREA') { if (old.value !== now.value) old.value = now.value; return; }
  children(old, now);
  if ((old.tagName === 'INPUT' || old.tagName === 'SELECT') && old.value !== now.value) old.value = now.value;
  if (['radio', 'checkbox'].includes(old.type) && old.checked !== now.checked) old.checked = now.checked;
}
function children(old, now) {
  let at = old.firstChild;
  for (const n of [...now.childNodes]) {
    let o = at; while (o && key(o) !== key(n)) o = o.nextSibling;
    if (!o) { old.insertBefore(document.importNode(n, true), at); continue; }
    while (at !== o) { const next = at.nextSibling; at.remove(); at = next; }
    at = o.nextSibling; same(o, n);
  }
  while (at) { const next = at.nextSibling; at.remove(); at = next; }
}
export function morph(el, html) { const t = document.createElement('template'); t.innerHTML = html; children(el, t.content); }
