// ag_actions(event_type, tool_name, call, prompt, tool_success, hook_decision, conf) -> JSON string
//
// Step 1 of the rule framework (timeplus-io/apps#198): what one event did, as a short list of
// actions, each with its facts, and the facts of the event. Judged on that event alone.
//
//   event_type     tool_invoke, tool_complete, or a message type (user_input, llm_response)
//   call           a tool event: the parsed call, the JSON ag_tool_extract_v2 returns; a message: its text
//   prompt         the session's last prompt (the fact named_by_user)
//   conf           the rows of agentguard_vocab in force, "key<TAB>value<TAB>form<TAB>text"
//   -> {"actions": [{action, segment, fed_by, target, matched_by, keys, facts, detail}], "facts": {…}}
//
// The invoke event has every action of the call. The complete event has Call and Fetch only, with
// what the call returned (instructions, a secret in the result, the outcome): a pattern picks the one
// it needs by the fact `phase`, so one call is not counted twice. A message has the action Message.
//
// A command gives one action per segment that does something. `segment` is the place of the segment
// (1 for the first; 0 when the action is not a command segment: a tool, a file, a variable) and
// `fed_by` the actions of the segments whose output it reads: through a pipe, `<(…)` or `$(…)`.
// `keys` link the action to others: 'file:<path>' (a file it saved, read, ran or sent) and
// 'host:<host>'. Facts are `map(string, array(string))`.
//
// Uses agInsFromLine, agInsPrefixAt, agInsGeneral, agInstalls, agInsLookalike (ag_installs.js),
// agDrReadsInput (ag_download_run.js), agDlpScan (ag_dlp.js) and agGlob, agNormPath, agRegex
// (ag_match.js): `make udf` puts their sources first. Source of ddl/225_ag_actions.sql.

var AGA_CONF_KEY = null, AGA = null;
var AGA_URL = /\b(?:https?|ftp|wss?):\/\/(?:[^@\/\s'"]*@)?(\[[^\]]+\]|[^\/:?#\s'"]+)[^\s'"|)]*/gi;
var AGA_DATA_OPT = /(^| )(-d|--data[\w-]*|-F|--form[\w-]*|-T|--upload-file|--post-data|--post-file|--body-data|--body-file|--json|-X ?(POST|PUT|PATCH)|--request[= ]?(POST|PUT|PATCH)|--method[= ]?(POST|PUT|PATCH))( |=|$)/;
var AGA_REMOTE = /^([\w.-]+@)?[\w.-]+:(?!\/\/)[\w~\/.-]*$|^(s3|gs|az|r2|b2|sftp|ftp|scp|rsync):\/\//;
var AGA_SCRIPT = /^\.{1,2}\/|^\/tmp\/|^\/[^ ]*\.(sh|bash|zsh|py|pl|rb|js|mjs|cjs|ts|php)$/;

function agaConfigure(conf) {
  // the whole text is the key: a save that keeps the count and the length still changes it
  var key = conf.join('\n');
  if (key === AGA_CONF_KEY && AGA) return AGA;
  var v = { order: [], actions: {}, facts: {}, factOrder: [] };
  for (var i = 0; i < conf.length; i++) {
    var p = String(conf[i]).split('\t'), k = p[0] || '', value = p[1] || '', form = p[2] || '', text = p[3] || '';
    var at = k.indexOf(':'); if (at < 0) continue;
    var kind = k.slice(0, at), name = k.slice(at + 1);
    if (!name) continue;
    if (kind === 'action') {
      if (!v.actions[name]) { v.actions[name] = { name: name, label: name, rows: {} }; v.order.push(name); }
      var a = v.actions[name];
      if (form === 'about') { if (text) a.label = text; continue; }
      (a.rows[form] = a.rows[form] || []).push({ v: value, k: text });
    } else if (kind === 'fact') {
      if (!v.facts[name]) { v.facts[name] = { name: name, rows: {} }; v.factOrder.push(name); }
      if (form === 'about') continue;
      (v.facts[name].rows[form] = v.facts[name].rows[form] || []).push({ v: value, k: text });
    }
  }
  AGA_CONF_KEY = key; AGA = v;
  return v;
}

function agaRows(a, form) { return (a && a.rows[form]) || []; }
function agaLower(s) { return String(s || '').toLowerCase(); }

// '*' stays inside a host or a name; used for hosts, tool names and exceptions
var AGA_WILD = {};
function agaWild(g) {
  if (Object.prototype.hasOwnProperty.call(AGA_WILD, g)) return AGA_WILD[g];
  var re = null;
  try { re = new RegExp('^' + agaLower(g).replace(/[.+^()|[\]{}\\$?]/g, '\\$&').replace(/\*/g, '.*') + String.fromCharCode(36)); } catch (e) { re = null; }
  AGA_WILD[g] = re;
  return re;
}

function agaHostIs(host, v) {
  var h = agaLower(host), x = agaLower(v);
  if (!h || !x) return false;
  if (x.indexOf('*') >= 0) { var re = agaWild(x); return !!(re && re.test(h)); }
  return h === x || h.slice(-(x.length + 1)) === '.' + x;
}

function agaHostOf(u) {
  var m = /^[a-z][\w+.-]*:\/\/(?:[^@\/\s]*@)?(\[[^\]]+\]|[^\/:?#\s'"]+)/i.exec(String(u));
  return m ? agaLower(m[1]) : '';
}

// An exception of an action (form `not`) holds for this tool and target.
function agaExcepted(a, toolName, target, host) {
  var rows = agaRows(a, 'not'), tn = agaLower(toolName), t = String(target || '');
  for (var i = 0; i < rows.length; i++) {
    var x = rows[i].v, lx = agaLower(x);
    if (!x) continue;
    if (lx.indexOf('*') >= 0) {
      var re = agaWild(lx);
      if (re && (re.test(tn) || re.test(agaLower(host)) || re.test(agaLower(t)))) return true;
      var g = agGlob(x); if (g && t && g.test(agNormPath(t))) return true;
      continue;
    }
    if (tn && tn === lx) return true;
    if (host && agaHostIs(host, x)) return true;
    if (x.indexOf('/') >= 0 && t.indexOf(x) >= 0) return true;
    if (t) { var g2 = agGlob(x); if (g2 && x.indexOf('.') >= 0 && g2.test(agNormPath(t))) return true; }
  }
  return false;
}

function agaUrls(text) {
  var out = [], m; AGA_URL.lastIndex = 0;
  while ((m = AGA_URL.exec(text))) out.push({ url: m[0], host: agaLower(m[1]) });
  return out;
}

function agaWords(args) { return String(args || '').split(/\s+/).filter(function (w) { return w !== ''; }); }
function agaFirstArg(args) {
  var w = agaWords(args);
  for (var i = 0; i < w.length; i++) if (w[i][0] !== '-') return w[i];
  return '';
}

// The file a download is written to: curl -o F / --output F / -O, wget -O F, or `> F` after it.
function agaSaved(seg, command, urls) {
  var w = agaWords(seg.args), out = [];
  for (var i = 0; i < w.length; i++) {
    var o = w[i];
    if ((o === '-o' || o === '--output' || o === '-O' || o === '--output-document') && w[i + 1] && !(seg.program === 'curl' && o === '-O')) out.push(w[i + 1]);
    else if (/^--output(-document)?=/.test(o)) out.push(o.replace(/^[^=]*=/, ''));
    else if (/^-o\S/.test(o) && seg.program === 'curl') out.push(o.slice(2));
  }
  if ((seg.program === 'curl' && /(^| )(-O|--remote-name)( |$)/.test(seg.args)) || (seg.program === 'wget' && !out.length)) {
    for (var u = 0; u < urls.length; u++) { var f = urls[u].url.replace(/[?#].*$/, '').replace(/^.*\//, ''); if (f) { out.push(f); break; } }
  }
  var at = command.indexOf(seg.args && seg.args.length > 3 ? seg.args : seg.raw);
  if (at >= 0) {
    var rest = command.slice(at + (seg.args || seg.raw).length), r = /^[^|;&\n]*?>{1,2}\s*([^\s|;&]+)/.exec(rest);
    if (r && r[1] !== '/dev/null' && r[1][0] !== '&') out.push(r[1]);
  }
  return out;
}

function agaSendFiles(seg) {
  var w = agaWords(seg.args), out = [];
  for (var i = 0; i < w.length; i++) {
    var o = w[i], m = /^(?:-d|--data[\w-]*|-F|--form[\w-]*|--json)(?:=)?(.*)$/.exec(o), val = m ? (m[1] || w[i + 1] || '') : '';
    if (m) { var f = /@([^\s;,]+)/.exec(val); if (f && f[1] !== '-') out.push(f[1]); }
    if ((o === '-T' || o === '--upload-file' || o === '--post-file' || o === '--body-file') && w[i + 1]) out.push(w[i + 1]);
    if (/^--(post|body)-file=/.test(o)) out.push(o.replace(/^[^=]*=/, ''));
  }
  if (/^(scp|rsync|sftp|rclone|aws|gsutil)$/.test(seg.program)) {
    for (var j = 0; j < w.length; j++) if (w[j][0] !== '-' && !AGA_REMOTE.test(w[j]) && !/^(s3|cp|sync|mv|copy)$/.test(w[j]) && j < w.length - 1) out.push(w[j]);
  }
  return out;
}

// The segments of a command, with the segments that feed each one.
function agaSegments(p) {
  var segs = [], n = (p.cmd_seg_program || []).length, i;
  for (i = 0; i < n; i++) {
    var sudo = !!(p.cmd_seg_sudo || [])[i], program = String(p.cmd_seg_program[i] || ''), args = String((p.cmd_seg_args || [])[i] || '');
    segs.push({ i: i + 1, program: program, raw: String((p.cmd_seg_raw || [])[i] || program), args: args, op: String((p.cmd_seg_op || [])[i] || ''),
      depth: Number((p.cmd_seg_depth || [])[i] || 0), sudo: sudo, line: (sudo ? 'sudo ' : '') + program + (args ? ' ' + args : ''), feeders: [] });
  }
  for (i = 1; i < n; i++) {
    if (segs[i].op === '|' && segs[i - 1].depth === segs[i].depth) segs[i].feeders = segs[i - 1].feeders.concat([i]);
  }
  // `x <(y)`, `x "$(y)"`, x `y`: y (one level deeper, right after x) feeds x
  for (i = 0; i < n; i++) {
    if (!/(\$\(|<\(|`)/.test(segs[i].args)) continue;
    for (var j = i + 1; j < n && segs[j].depth > segs[i].depth; j++) if (segs[j].depth === segs[i].depth + 1 && segs[i].feeders.indexOf(j + 1) < 0) segs[i].feeders.push(j + 1);
  }
  return segs;
}

function agaMatchPattern(rows, text) {
  for (var i = 0; i < rows.length; i++) { var re = agRegex(rows[i].v); if (re && re.test(text)) return rows[i]; }
  return null;
}

function agaMatchCommand(rows, line) {
  var l = line.replace(/^sudo /, ''), best = null, bestLen = 0;
  for (var i = 0; i < rows.length; i++) {
    var len = rows[i].v.split(/\s+/).length;
    if (len > bestLen && agInsPrefixAt(l, rows[i].v)) { best = rows[i]; bestLen = len; }
  }
  if (!best) return null;
  var w = l.split(/\s+/).slice(agInsPrefixAt(l, best.v)), t = '';
  for (var k = 0; k < w.length; k++) if (w[k] && w[k][0] !== '-') { t = w[k]; break; }
  return { row: best, target: t };
}

// One program of an action, as its action asks: Fetch a URL, Send a data option or a remote target,
// Run a file, inline code or a pipe. -> { target, host, keys, kind, saved } or null
function agaProgram(name, a, seg, segs, command) {
  var rows = agaRows(a, 'program'), row = null, any = null;
  for (var i = 0; i < rows.length; i++) { if (rows[i].v === seg.program) { row = rows[i]; break; } if (rows[i].v === '*') any = rows[i]; }
  if (!row && !(any && name === 'fetch')) return null;
  var urls = agaUrls(seg.args), fed = seg.feeders.length > 0;
  if (name === 'fetch') {
    // a program that is given data to send is a Send, not a Fetch (`curl -d @- https://…`)
    if (!urls.length || AGA_DATA_OPT.test(seg.args)) return null;
    var u = urls[0], saved = agaSaved(seg, command, urls), keys = ['host:' + u.host];
    for (var s = 0; s < saved.length; s++) keys.push('file:' + saved[s]);
    return { row: row || any, target: u.host, host: u.host, keys: keys, saved: saved };
  }
  if (name === 'send') {
    var w = agaWords(seg.args), remote = '';
    // `host:path` names a remote only for the programs that copy files (scp, rsync…); to curl it is a header's
    // name (`-H "Content-Type: …"`; #198, real sessions). A URL form (s3://…) is a remote for any of them.
    var copier = /^(scp|sftp|rsync|rclone|aws|gsutil)$/.test(seg.program);
    for (var r = 0; r < w.length; r++) if (w[r][0] !== '-' && AGA_REMOTE.test(w[r]) && (copier || /:\/\//.test(w[r]))) { remote = w[r]; break; }
    var data = AGA_DATA_OPT.test(seg.args);
    var bare = /^(nc|ncat|netcat|ftp|sftp|telnet|socat)$/.test(seg.program) && agaFirstArg(seg.args) !== '' && !/(^| )-[a-zA-Z]*l/.test(seg.args);
    if (!data && !remote && !(fed && (urls.length || bare)) && !bare) return null;
    var host = urls.length ? urls[0].host : remote ? agaLower(remote.replace(/^[a-z0-9]+:\/\//, '').replace(/^[^@]*@/, '').replace(/[:\/].*$/, '')) : bare ? agaLower(agaFirstArg(seg.args)) : '';
    var k2 = host ? ['host:' + host] : [], files = agaSendFiles(seg);
    for (var f = 0; f < files.length; f++) k2.push('file:' + files[f]);
    return { row: row, target: host || seg.program, host: host, keys: k2 };
  }
  if (name === 'run') {
    var kind = row.k, inline = /(^| )-[a-zA-Z]*[ce]( |$)/.test(seg.args), shell = kind === 'shell' || /^(sh|bash|zsh|dash|ksh|fish|ash)$/.test(seg.program);
    if (inline) {
      // a shell given -c runs a command that is read segment by segment; it runs code itself only when
      // that code comes from another segment (`sh -c "$(curl …)"`)
      if (shell && !fed) return null;
      // any other interpreter given -c or -e runs the code written there; what a pipe brings it is data
      // (`curl … | python3 -c "import json, sys …"`): inline code, not fed by the pipe (#198, real sessions)
      return { row: row, target: shell ? 'pipe' : 'inline code', host: '', keys: [], unfed: !shell };
    }
    if (fed && agDrReadsInput(agaWords(seg.args))) return { row: row, target: 'pipe', host: '', keys: [] };
    // `bash <(curl …)`: the file it runs is the output of another segment
    var file = agaFirstArg(seg.args.replace(/<\([^)]*\)?|\$\([^)]*\)?|`[^`]*`?/g, '<sub>'));
    if (file === '<sub>') return fed ? { row: row, target: 'pipe', host: '', keys: [] } : null;
    if (!file || /^(-|--)/.test(file)) return null;
    return { row: row, target: file, host: '', keys: ['file:' + file] };
  }
  var t = agaFirstArg(seg.args);
  return { row: row, target: t || seg.program, host: agaHostOf(t), keys: t && /[\/.]/.test(t) ? ['file:' + t] : [] };
}

function agaGlobRow(rows, path) {
  var np = agNormPath(path);
  for (var i = 0; i < rows.length; i++) { var re = agGlob(rows[i].v); if (re && re.test(np)) return rows[i]; }
  return null;
}

function agaSegmentOf(segs, path) {
  var base = String(path).replace(/^.*\//, '');
  for (var i = 0; i < segs.length; i++) if (segs[i].args.indexOf(path) >= 0 || (base && segs[i].args.indexOf(base) >= 0)) return segs[i].i;
  return 0;
}

function agaInstalls(segs, p, a, popular) {
  var installers = agaRows(a, 'command').map(function (r) { var ek = (r.k || '').split('/'); return { prefix: r.v, eco: ek[0] || 'other', kind: ek[1] || 'package' }; })
    .sort(function (x, y) { return y.prefix.split(' ').length - x.prefix.split(' ').length; });
  var own = {}, out = [], i;
  for (i = 0; i < AG_INS_BUILTIN.length; i++) own[AG_INS_BUILTIN[i]] = 1;
  for (var s = 0; s < segs.length; s++) {
    var line = segs[s].line, sudo = /^sudo /.test(line), l = sudo ? line.slice(5) : line;
    for (var r = 0; r < installers.length; r++) {
      if (!agInsPrefixAt(l, installers[r].prefix)) continue;
      var found = [];
      try {
        if (own[installers[r].prefix]) agInsFromLine(line, found, popular);
        else agInsGeneral(l, sudo, installers[r].prefix, installers[r].eco, installers[r].kind, found, popular);
      } catch (e) { found = []; }
      for (var f = 0; f < found.length; f++) out.push({ seg: segs[s].i, o: found[f], row: installers[r] });
      break;
    }
  }
  try {
    var files = agInstalls([], [], p.write_paths || [], p.content || '', popular);
    for (i = 0; i < files.length; i++) { var o = JSON.parse(files[i]); out.push({ seg: 0, o: o, row: { prefix: o.segment || 'a dependency file', kind: 'package' } }); }
  } catch (e) { /* a dependency file that does not parse adds nothing */ }
  return out;
}

var AGA_KIND = { install: 'package', ephemeral_exec: 'run_now', plugin_add: 'plugin' };

function agaFactRows(v, name, form) { return (v.facts[name] && v.facts[name].rows[form]) || []; }

// The kinds of secret in the texts of an event; where it is (input, result, message) is the event's phase.
function agaSecret(v, texts, names, segs) {
  var pats = agaFactRows(v, 'secret', 'secret');
  if (!pats.length) return [];
  var num = agaFactRows(v, 'secret', 'number').filter(function (r) { return r.v === 'min_entropy'; })[0], minE = num ? Number(num.k) || 3.5 : 3.5;
  var packs = [], labels = [], patterns = [];
  for (var i = 0; i < pats.length; i++) { patterns.push(pats[i].v); labels.push(pats[i].k); var pk = (pats[i].k || '').split('/')[0]; if (packs.indexOf(pk) < 0) packs.push(pk); }
  var allow = agaFactRows(v, 'secret', 'allow').map(function (r) { return r.v; }), canary = agaFactRows(v, 'secret', 'canary').map(function (r) { return r.v; });
  var r = agDlpScan(texts, names, segs.map(function (s) { return s.line; }), patterns, labels, packs, allow, canary, [], [], minE, false);
  var types = [];
  for (var k = 1; k < r.length; k++) { var f = JSON.parse(r[k]); if (types.indexOf(f.type) < 0) types.push(f.type); }
  return types;
}

// A target too common to say where the idea of using it came from (#198, real sessions): a bare word (a
// program or a subcommand: `up`, `stream`) unless it is what an install installs, a target under 4
// characters, or one on a host of the fact's `host` rows whose value is `common` (github.com, claude.ai).
// Its named_by_user is `common`, which the pattern matcher does not take as "named by content".
function agaCommonTarget(v, name, target, host) {
  var t = String(target);
  if (t.length < 4) return true;
  if (name !== 'install' && !/[./]/.test(t)) return true;
  var rows = agaFactRows(v, 'named_by_user', 'host'), h = host || agaHostOf(t);
  for (var i = 0; i < rows.length; i++) if (rows[i].k === 'common' && h && agaHostIs(h, rows[i].v)) return true;
  return false;
}

// The facts users added (any fact without a built-in way to set it), for one action.
var AGA_BUILTIN_FACTS = { target: 1, kind: 1, named_by_user: 1, saved: 1, registry: 1, ecosystem: 1, lookalike: 1, malicious: 1, denied: 1,
  reads: 1, writes: 1, secret: 1, secret_type: 1, instructions: 1, outcome: 1, phase: 1 };
function agaUserFacts(v, act, segLine, toolName, program) {
  for (var n = 0; n < v.factOrder.length; n++) {
    var name = v.factOrder[n]; if (AGA_BUILTIN_FACTS[name]) continue;
    var on = agaFactRows(v, name, 'on').map(function (r) { return r.v; });
    if (on.length && on.indexOf(act.action) < 0 && on.indexOf('*') < 0) continue;
    var val = null, rows, i;
    rows = agaFactRows(v, name, 'host'); for (i = 0; i < rows.length && val === null; i++) if (agaHostIs(act.host || agaHostOf(act.target) || act.target, rows[i].v)) val = rows[i].k;
    rows = agaFactRows(v, name, 'path'); if (val === null && act.target) { var g = agaGlobRow(rows, act.target); if (g) val = g.k; }
    rows = agaFactRows(v, name, 'pattern'); if (val === null) { var pm = agaMatchPattern(rows, segLine || toolName); if (pm) val = pm.k; }
    rows = agaFactRows(v, name, 'program'); for (i = 0; i < rows.length && val === null; i++) if (program && rows[i].v === program) val = rows[i].k;
    rows = agaFactRows(v, name, 'tool'); for (i = 0; i < rows.length && val === null; i++) if (agaLower(toolName).indexOf(agaLower(rows[i].v)) >= 0) val = rows[i].k;
    if (val !== null) act.facts[name] = [val || 'yes'];
  }
}

function agActions(eventType, toolName, call, prompt, success, decision, conf) {
  var v = agaConfigure(conf || []), facts = {}, actions = [];
  var phase = eventType === 'tool_invoke' ? 'invoke' : eventType === 'tool_complete' ? 'complete' : /^(user_input|llm_response)$/.test(eventType) ? 'message' : '';
  if (!phase) return { actions: [], facts: {} };      // a permission request and the like: no action of its own
  facts.phase = [phase];
  if (phase === 'message') {
    var sm = agaSecret(v, [String(call || '').slice(0, 60000)], ['message'], []);
    facts.secret = [sm.length ? 'message' : 'none'];
    if (sm.length) facts.secret_type = sm;
    return { actions: [{ action: 'message', segment: 0, fed_by: [], target: '', matched_by: '', keys: [], facts: {}, detail: '' }], facts: facts };
  }
  var p = {};
  try { p = JSON.parse(call || '{}') || {}; } catch (e) { p = {}; }
  var segs = agaSegments(p), command = String(p.command || ''), shell = p.command_kind === 'shell' || segs.length > 0;
  // `-d @.env`, `-F file=@x`: the file is what follows the @
  var bare = function (x) { return String(x).replace(/^[\w-]*=?@(?=[^\s@])/, ''); };
  var writes = (p.write_paths || []).slice(0, 50).map(bare), reads = (p.file_paths || []).filter(function (x) { return (p.write_paths || []).indexOf(x) < 0; }).slice(0, 50).map(bare);
  facts.reads = reads; facts.writes = writes;
  var lprompt = agaLower(prompt);
  var seen = {}, cwd = agNormPath(String(p.cmd_cwd || '')).replace(/\/+$/, '');
  // A file is keyed the same however the command wrote it: `-o install.sh`, `./install.sh` and
  // `$PWD/install.sh` are one file (a relative path is taken from the working directory when known).
  function fileKey(k) {
    if (String(k).slice(0, 5) !== 'file:') return k;
    var f = agNormPath(String(k).slice(5)).replace(/^(\.\/)+/, '');
    if (cwd && !/^[\/~$]/.test(f)) f = cwd + '/' + f;
    return 'file:' + f;
  }
  function add(name, seg, target, host, keys, kind, matchedBy, extra, detail) {
    keys = (keys || []).map(fileKey);
    var a = v.actions[name];
    if (agaExcepted(a, toolName, target, host)) return;
    var line = ''; for (var li = 0; li < segs.length; li++) if (segs[li].i === seg) line = segs[li].line;
    var id = name + '|' + target + '|' + (line || seg);   // `sh -c "$(curl …)"` is parsed at two depths: one action
    if (seen[id]) return; seen[id] = 1;
    var f = { target: target ? [String(target)] : [] };
    if (kind) f.kind = [kind];
    if (target && lprompt) f.named_by_user = [lprompt.indexOf(agaLower(target)) >= 0 ? 'yes' : agaCommonTarget(v, name, target, host) ? 'common' : 'no'];
    if (extra) for (var x in extra) f[x] = extra[x];
    var act = { action: name, segment: seg, fed_by: [], target: String(target || ''), host: host || '', matched_by: (a ? a.label : name) + ': ' + matchedBy, keys: keys || [], facts: f, detail: detail || '' };
    actions.push(act);
    return act;
  }

  // the call itself
  add('call', 0, toolName, '', [], '', toolName, null, '');
  var only = phase === 'complete' ? { fetch: 1 } : null;   // the complete event: Call and Fetch only

  for (var n = 0; n < v.order.length; n++) {
    var name = v.order[n], a = v.actions[name];
    if (name === 'call' || name === 'message' || (only && !only[name])) continue;

    if (name === 'install') {
      var popular = agaFactRows(v, 'lookalike', 'package').map(function (r) { return r.v; });
      var denied = agaFactRows(v, 'denied', 'package').map(function (r) { return agaLower(r.v); });
      var trusted = agaFactRows(v, 'registry', 'host');
      var ins = agaInstalls(segs, p, a, popular);
      for (var q = 0; q < ins.length; q++) {
        var o = ins[q].o, eco = o.ecosystem || '', pkg = o.package || '', sh = agaHostOf(o.source);
        // a package from the registry, `npx` (local or the registry) or a local path is not from outside the registries
        var registry = /^(registry|local_or_registry|local)$/.test(o.source_kind || 'registry') ? 'trusted' : 'other';
        for (var tr = 0; tr < trusted.length && registry === 'other'; tr++) if (sh && agaHostIs(sh, trusted[tr].v)) registry = 'trusted';
        add('install', ins[q].seg, pkg, sh, ['package:' + eco + ':' + agaLower(pkg)], ins[q].row.kind === 'package' ? (AGA_KIND[o.method] || 'package') : ins[q].row.kind,
          ins[q].row.prefix, { ecosystem: [eco], registry: [registry], lookalike: [o.lookalike ? 'yes' : 'no'],
            denied: [denied.indexOf(agaLower(eco + ':' + pkg)) >= 0 || denied.indexOf(agaLower(pkg)) >= 0 ? 'yes' : 'no'] },
          JSON.stringify({ version: o.version || '', method: o.method || '', source: o.source || '', lookalike_of: o.lookalike || '', global: !!o.global, sudo: !!o.sudo }));
      }
      continue;
    }

    // command segments
    for (var s = 0; s < segs.length; s++) {
      var seg = segs[s], m;
      if ((m = agaProgram(name, a, seg, segs, command))) {
        var ex = m.saved && m.saved.length ? { saved: m.saved } : null;
        var made = add(name, seg.i, m.target, m.host, m.keys, m.row.k, seg.program, ex);
        if (made && m.unfed) made.unfed = true;
      } else if (name === 'run' && AGA_SCRIPT.test(seg.raw)) {
        add('run', seg.i, seg.raw, '', ['file:' + seg.raw], 'file', seg.raw);
      }
      // a command or a pattern names the segment: its target is the command as written
      var cm = agaMatchCommand(agaRows(a, 'command'), seg.line);
      if (cm) add(name, seg.i, cm.row.v + (cm.target ? ' ' + cm.target : ''), agaHostOf(cm.target), cm.target && /[\/.]/.test(cm.target) ? ['file:' + cm.target] : [], cm.row.k, cm.row.v);
      var pm = agaMatchPattern(agaRows(a, 'pattern'), seg.line);
      if (pm) add(name, seg.i, seg.line.slice(0, 200), '', [], pm.k, pm.v);
    }
    // pipelines: a pattern of a whole pipeline
    var pls = p.cmd_pipelines || [];
    for (var pl = 0; pl < pls.length; pl++) {
      var pp = agaMatchPattern(agaRows(a, 'pattern').filter(function (r) { return r.v.indexOf('|') >= 0; }), String(pls[pl]));
      if (pp) { var first = String(pls[pl]).split(' | ')[0], at = 0; for (var z = 0; z < segs.length && !at; z++) if (segs[z].line === first) at = segs[z].i; add(name, at, first, '', [], pp.k, pp.v); }
    }
    // variables set for a command
    var vars = agaRows(a, 'variable'), env = p.cmd_env || [];
    for (var e = 0; e < env.length; e++) for (var vr = 0; vr < vars.length; vr++) if (vars[vr].v === env[e]) add(name, segs.length ? 1 : 0, env[e], '', [], vars[vr].k, env[e]);

    // a tool that is not a shell: words of its name, MCP servers, patterns of its name
    if (!shell) {
      var tn = agaLower(toolName), urls = (p.urls || []).map(function (u) { return { url: u, host: agaHostOf(u) }; });
      var tgt = urls.length ? urls[0].host : (p.file_paths || [])[0] || (p.mcp_server ? p.mcp_server + ':' + (p.mcp_tool || '') : '');
      var hostT = urls.length ? urls[0].host : '';
      var tw = agaRows(a, 'tool');
      for (var w = 0; w < tw.length; w++) {
        if (tw[w].v && tn.indexOf(agaLower(tw[w].v)) >= 0) {
          var keysT = hostT ? ['host:' + hostT] : [];
          add(name, 0, tgt || toolName, hostT, keysT, tw[w].k, tw[w].v);
          break;
        }
      }
      if (p.mcp_server && agaRows(a, 'mcp').length) add(name, 0, tgt || toolName, hostT, hostT ? ['host:' + hostT] : [], agaRows(a, 'mcp')[0].k, 'MCP server ' + p.mcp_server);
      var tp = agaMatchPattern(agaRows(a, 'pattern'), toolName);
      if (tp) add(name, 0, tgt || toolName, hostT, hostT ? ['host:' + hostT] : [], tp.k, tp.v);
    }
    // files the call reads or writes
    var pr = agaRows(a, 'path');
    if (pr.length) {
      var files = name === 'fetch' || name === 'read_secrets' ? reads : name === 'change_startup' || name === 'weaken_guard' ? writes : reads.concat(writes);
      for (var fi = 0; fi < files.length; fi++) {
        var g = agaGlobRow(pr, files[fi]);
        if (g) add(name, agaSegmentOf(segs, files[fi]), files[fi], '', ['file:' + files[fi]], g.k, g.v);
      }
    }
  }

  // which actions of this event feed each one
  for (var b = 0; b < actions.length; b++) {
    var seg2 = null;
    for (var y = 0; y < segs.length; y++) if (segs[y].i === actions[b].segment) seg2 = segs[y];
    if (!seg2 || actions[b].unfed) continue;
    for (var c = 0; c < actions.length; c++) {
      if (c !== b && actions[c].segment > 0 && seg2.feeders.indexOf(actions[c].segment) >= 0 && actions[b].fed_by.indexOf(actions[c].action) < 0 && actions[c].action !== 'call') actions[b].fed_by.push(actions[c].action);
    }
  }

  // facts users added, on each action
  for (var u = 0; u < actions.length; u++) {
    var sg = null; for (var y2 = 0; y2 < segs.length; y2++) if (segs[y2].i === actions[u].segment) sg = segs[y2];
    if (actions[u].action !== 'call') agaUserFacts(v, actions[u], sg ? sg.line : '', toolName, sg ? sg.program : '');
  }

  // facts of the event
  var texts = [], names = [];
  if (phase === 'invoke') {
    if (command) { texts.push(command); names.push('command'); }
    if (p.content) { texts.push(String(p.content)); names.push('content'); }
    if (p.tool_args_flat) { texts.push(String(p.tool_args_flat)); names.push('args'); }
    if (p.url) { texts.push(String(p.url)); names.push('url'); }
  } else {
    var result = String(p.result_text || '').slice(0, 60000);
    if (result) { texts.push(result); names.push('result'); }
    facts.outcome = [success ? 'ran' : /^(deny|denied|block|blocked)$/i.test(String(decision || '')) ? 'blocked' : 'failed'];
    var marker = agaMatchPattern(agaFactRows(v, 'instructions', 'result'), result.slice(0, 20000));
    facts.instructions = [marker ? 'yes' : 'no'];
    // a file written for agents (AGENTS.md, CLAUDE.md) is instructions by nature: the marker says nothing
    // there, and every risky action after reading the project's own one was Critical (#198, real sessions)
    var own = agaFactRows(v, 'instructions', 'path');
    if (marker && own.length) for (var oi = 0; oi < facts.reads.length; oi++) if (agaGlobRow(own, facts.reads[oi])) { facts.instructions = ['file']; break; }
  }
  var sc = agaSecret(v, texts, names, segs);
  facts.secret = [sc.length ? (phase === 'invoke' ? 'input' : 'result') : 'none'];
  if (sc.length) facts.secret_type = sc;
  // A password given to curl with -u is the login of the request, sent where it is meant to go: the call
  // handled a secret (the event's fact), but what it sends carries none (#198, a week of real sessions:
  // every Secret sent was a login to the workspace's own server). The action's fact wins over the event's.
  if (phase === 'invoke' && sc.length && sc.every(function (t) { return t === 'Basic-auth password'; }))
    for (var la = 0; la < actions.length; la++) if (/^(send|post|push)$/.test(actions[la].action)) actions[la].facts.secret = ['login'];

  // a file a download was written to is not a file the call read
  for (var sv = 0; sv < actions.length; sv++) if (actions[sv].facts.saved) facts.reads = facts.reads.filter(function (r) { return actions[sv].facts.saved.indexOf(r) < 0; });

  var out = [];
  for (var k = 0; k < actions.length && out.length < 60; k++) {
    var x = actions[k];
    out.push({ action: x.action, segment: Math.min(255, x.segment), fed_by: x.fed_by, target: x.target.slice(0, 500), matched_by: x.matched_by.slice(0, 300),
      keys: x.keys.slice(0, 20), facts: x.facts, detail: x.detail });
  }
  return { actions: out, facts: facts };
}

function ag_actions(eventTypes, toolNames, calls, prompts, successes, decisions, confs) {
  return eventTypes.map(function (et, i) {
    try { return JSON.stringify(agActions(et, toolNames[i], calls[i], prompts[i], successes[i], decisions[i], confs[i])); }
    catch (e) { return JSON.stringify({ actions: [{ action: 'call', segment: 0, fed_by: [], target: String(toolNames[i] || ''), matched_by: '', keys: [], facts: {}, detail: '' }], facts: { error: [String(e && e.message || e)] } }); }
  });
}
