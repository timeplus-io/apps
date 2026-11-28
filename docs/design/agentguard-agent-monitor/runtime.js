/* Minimal stand-in for the design canvas runtime: renders the <template id="dc"> with the values from Component.renderVals(). */
(function () {
  var root = document.getElementById('root'), tpl = document.getElementById('dc'), comp, queued = false;
  function DCLogic() { this.state = null; this.props = {}; }
  DCLogic.prototype.setState = function (s) { this.state = Object.assign({}, this.state, s); schedule(); };
  DCLogic.prototype.forceUpdate = schedule;
  window.DCLogic = DCLogic;
  function schedule() { if (queued) return; queued = true; requestAnimationFrame(function () { queued = false; render(); }); }
  function lookup(path, scope) {
    path = path.trim();
    if (path === 'true') return true; if (path === 'false') return false; if (path !== '' && !isNaN(path)) return +path;
    var parts = path.split('.'), v = undefined, s = scope;
    while (s) { if (Object.prototype.hasOwnProperty.call(s.vars, parts[0])) { v = s.vars[parts[0]]; break; } s = s.parent; }
    for (var i = 1; i < parts.length && v != null; i++) v = v[parts[i]];
    return v;
  }
  var HOLE = /\{\{([^}]*)\}\}/g, WHOLE = /^\s*\{\{([^}]*)\}\}\s*$/;
  function interp(str, scope) { return str.replace(HOLE, function (_, p) { var v = lookup(p, scope); return v == null ? '' : String(v); }); }
  var BTN = 'display:inline-flex;align-items:center;gap:8px;height:32px;padding:0 12px;border-radius:4px;font:600 14px/1 Inter,sans-serif;cursor:pointer;';
  function build(node, scope, out) {
    if (node.nodeType === 3) { out.appendChild(document.createTextNode(interp(node.nodeValue, scope))); return; }
    if (node.nodeType !== 1) return;
    var tag = node.localName, i;
    if (tag === 'helmet') return;
    if (tag === 'sc-for') {
      var list = lookup((node.getAttribute('list').match(WHOLE) || [])[1] || '', scope) || [], as = node.getAttribute('as');
      list.forEach(function (item, idx) { var vars = { $index: idx }; vars[as] = item; kids(node, { vars: vars, parent: scope }, out); });
      return;
    }
    if (tag === 'sc-if') { if (lookup((node.getAttribute('value').match(WHOLE) || [])[1] || '', scope)) kids(node, scope, out); return; }
    if (tag === 'x-import') {
      var name = (node.getAttribute('component-from-global-scope') || '').split('.').pop(), el;
      if (name === 'Button') {
        el = document.createElement('button'); el.type = 'button';
        el.setAttribute('style', BTN + (node.getAttribute('variant') === 'secondary' ? 'background:#FFFFFF;color:#231F2B;border:1px solid #B5B4B8' : 'background:#D53F8C;color:#FFFFFF;border:1px solid #D53F8C'));
      } else {
        el = document.createElement('div'); el.setAttribute('style', 'background:#FFFFFF;border:1px solid #DAD9DB;border-radius:4px;padding:24px');
        var t = node.getAttribute('title'); if (t) { var h2 = document.createElement('h2'); h2.setAttribute('style', 'margin:0 0 16px;font:600 14px/1.4 Inter,sans-serif;color:#231F2B'); h2.textContent = interp(t, scope); el.appendChild(h2); }
      }
      kids(node, scope, el); out.appendChild(el); return;
    }
    var clone = document.importNode(node, false);
    for (i = clone.attributes.length - 1; i >= 0; i--) clone.removeAttribute(clone.attributes[i].name);
    for (i = 0; i < node.attributes.length; i++) {
      var a = node.attributes[i], m = a.value.match(WHOLE);
      if (m) {
        var v = lookup(m[1], scope);
        if (/^on[A-Z]/.test(a.name) || /^on/.test(a.name) && typeof v === 'function') { if (typeof v === 'function') clone.addEventListener(a.name.slice(2).toLowerCase(), v); }
        else if (v != null && v !== false) clone.setAttribute(a.name, String(v));
      } else clone.setAttribute(a.name, interp(a.value, scope));
    }
    kids(node, scope, clone); out.appendChild(clone);
  }
  function kids(node, scope, out) { for (var c = node.firstChild; c; c = c.nextSibling) build(c, scope, out); }
  function render() {
    var frag = document.createDocumentFragment();
    kids(tpl.content, { vars: comp.renderVals(), parent: null }, frag);
    root.replaceChildren(frag);
  }
  window.mountDC = function (Component) { comp = new Component(); render(); if (comp.componentDidMount) comp.componentDidMount(); };
})();
