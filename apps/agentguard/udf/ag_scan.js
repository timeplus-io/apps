// ag_scan(event_type, call, message, lists) -> JSON [[part, text, segment, facts], ...]
//
// The parts of an event that no definition row can find by itself: each package it installs, and the secrets in it.
//   call     the parsed tool call (ag_tool_extract); message: the text of a prompt or a reply
//   lists    the rows of agentguard_vocab with kind install or secret, one per line: "name<TAB>part<TAB>op<TAB>value<TAB>gives".
//            One text, not an array: an array of 160 texts per event took half the time of the parse
// package: its text is the name, and it brings its own facts: kind (package, run_now, image, plugin), ecosystem,
//   registry (trusted, other), and lookalike=yes with resembles, denied=yes. An Install per package takes them over.
// secret: its text is the kind of the secret, never its value.
// The input of a call is read for secrets on tool_invoke, what came back on tool_complete.
// Uses agInsFromLine, agInsPrefixAt, agInsGeneral, agInstalls (ag_installs.js) and agDlpScan (ag_dlp.js).

var AGS_KEY = null, AGS = null;
function agsLists(lists) {
  if (lists === AGS_KEY) return AGS;
  var key = lists; lists = key ? key.split('\n') : [];
  var v = { installers: [], popular: [], trusted: [], denied: {}, patterns: [], labels: [], packs: [], allow: [], canary: [], minE: 3.5 }, own = {}, i;
  for (i = 0; i < AG_INS_BUILTIN.length; i++) own[AG_INS_BUILTIN[i]] = 1;
  for (i = 0; i < lists.length; i++) {
    var r = String(lists[i]).split('\t'), op = r[2], val = r[3], gives = r[4] || '';
    if (r[0] === 'denied') v.denied[val.toLowerCase()] = 1;
    else if (op === 'starts') { var ek = gives.split('/'); v.installers.push({ prefix: val, eco: ek[0] || 'other', kind: ek[1] || 'package', own: !!own[val] }); }
    else if (op === 'near') v.popular.push(val);
    else if (r[1] === 'package_source') v.trusted.push(val.toLowerCase());
    else if (op === 'finds') { v.patterns.push(val); v.labels.push(gives); var p = gives.split('/')[0]; if (v.packs.indexOf(p) < 0) v.packs.push(p); }
    else if (op === 'allow') v.allow.push(val);
    else if (op === 'canary') v.canary.push(val);
    else if (op === 'min_entropy') v.minE = Number(val) || 3.5;
  }
  v.installers.sort(function (a, b) { return b.prefix.split(' ').length - a.prefix.split(' ').length; });   // the longest first
  AGS_KEY = key; AGS = v; return v;
}

var AGS_KIND = { install: 'package', ephemeral_exec: 'run_now', plugin_add: 'plugin' };
function agsHost(u) { var m = /^[a-z][\w+.-]*:\/\/(?:[^@\/\s]*@)?(\[[^\]]+\]|[^\/:?#\s'"]+)/i.exec(String(u)); return m ? m[1].toLowerCase() : ''; }

function agScan(type, call, message, lists) {
  var v = agsLists(lists), out = [], p = {}, i;
  function put(part, text, seg, facts) { if (text && out.length < 300) out.push([part, String(text).slice(0, 500), seg, facts || []]); }
  function secrets(text, name, seg) {
    if (!text || !v.patterns.length) return 0;
    var r = agDlpScan([String(text).slice(0, 60000)], [name], [], v.patterns, v.labels, v.packs, v.allow, v.canary, [], [], v.minE, false), seen = {};
    for (var k = 1; k < r.length; k++) { var t = JSON.parse(r[k]).type; if (!seen[t]) { seen[t] = 1; put('secret', t, seg); } }
    return r.length - 1;
  }
  if (message) { secrets(message, 'message', 0); return out; }
  try { p = JSON.parse(call || '{}') || {}; } catch (e) { p = {}; }

  var lines = (p.cmd_lines || []).slice(0, (p.cmd_seg_program || []).length), n = 0;
  if (type === 'tool_complete') secrets(p.result_text, 'result', 0);
  if (type === 'tool_invoke') {
    for (i = 0; i < lines.length; i++) n += secrets(lines[i], 'command', i + 1);
    if (!n) secrets(p.command, 'command', 0);                                 // a heredoc, or a command that could not be split
    secrets(p.content, 'content', 0); secrets(p.tool_args_flat, 'args', 0); secrets(p.url, 'url', 0);
  }

  function install(o, kind, seg) {
    var eco = String(o.ecosystem || '').toLowerCase(), src = agsHost(o.source), ok = /^(registry|local_or_registry|local)$/.test(o.source_kind || 'registry');
    for (var t = 0; t < v.trusted.length && !ok; t++) ok = !!src && (src === v.trusted[t] || src.slice(-(v.trusted[t].length + 1)) === '.' + v.trusted[t]);
    var name = String(o.package).toLowerCase(), f = ['kind=' + (kind === 'package' ? AGS_KIND[o.method] || 'package' : kind), 'ecosystem=' + eco, 'registry=' + (ok ? 'trusted' : 'other')];
    if (o.lookalike) f.push('lookalike=yes', 'resembles=' + o.lookalike);
    if (v.denied[name] || v.denied[eco + ':' + name]) f.push('denied=yes');
    put('package', o.package, seg, f);
  }
  for (i = 0; i < lines.length; i++) {
    var l = String(lines[i]).replace(/^sudo /, ''), sudo = l !== lines[i];
    for (var r = 0; r < v.installers.length; r++) {
      if (!agInsPrefixAt(l, v.installers[r].prefix)) continue;
      var found = [], w = v.installers[r];
      try { if (w.own) agInsFromLine(lines[i], found, v.popular); else agInsGeneral(l, sudo, w.prefix, w.eco, w.kind, found, v.popular); } catch (e) { found = []; }
      for (var f = 0; f < found.length; f++) install(found[f], w.kind, i + 1);
      break;
    }
  }
  try { var files = agInstalls([], [], p.write_paths || [], p.content || '', v.popular); for (i = 0; i < files.length; i++) install(JSON.parse(files[i]), 'package', lines.length ? 1 : 0); } catch (e) { /* a file that does not parse adds nothing */ }
  return out;
}

function ag_scan(types, calls, messages, lists) {
  return types.map(function (t, i) { try { return JSON.stringify(agScan(t, calls[i], messages[i], lists[i])); } catch (e) { return '[]'; } });
}
