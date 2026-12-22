-- Generated from udf/ag_compile.js by `make udf`. Edit the source, not this file.
CREATE OR REPLACE FUNCTION ag_compile(text string, defines string, known array(string))
RETURNS string
LANGUAGE JAVASCRIPT AS $$
// The AgentGuard pattern language, compiled to rows of agentguard_pattern.
//
//   ag_compile(text, defines, known) -> JSON
//     text     one or more sentences: PATTERN name: ...   (DEFINE sentences may come with it)
//     defines  the saved DEFINE sentences that the text may use ('' when none)
//     known    the names step 1 makes, as 'action:fetch', 'group:leaves', 'fact:secret'. Empty: names are not checked
//   answer   {"ok": true,  "rows": [...], "warnings": [...]}
//            {"ok": false, "error": "...", "kind": "bad" | "unsupported", "rows": [], "warnings": []}
//
// Grammar (keywords in capitals; small letters are taken too)
//   file     = { define | pattern }
//   define   = "DEFINE" NAME ":" item
//   pattern  = "PATTERN" NAME ":" seq
//   seq      = step { "THEN" [ "WITHIN" TIME ] step }
//   step     = branch { "OR" branch }
//   branch   = item | "(" seq ")" | "ALL" "(" item { "," item } ")" [ "WITHIN" TIME ]
//   item     = NAME [ "AS" NAME ] [ "WHERE" cond { "AND" cond } ] [ "TIMES" N [ "WITHIN" TIME ] ]
//   cond     = FACT "=" VALUE | FACT "!=" VALUE | FACT "=" NAME "." FACT
//   TIME     = 90s | 10m
//
// A port of the prototype agp.py: the same rows and the same refusals for the same text.

var AGP_MAX_WINDOW = 1800;   // the join keeps 30 minutes of partial matches
var AGP_MAX_ROWS = 64;       // one pattern may not compile to more rows than this

var AGP_NOT_YET = {
  'no':     'absence needs a timer: nothing in step 2 fires when time passes',
  'not':    'absence needs a timer: nothing in step 2 fires when time passes',
  'across': 'a pattern stays inside one session: the matching view joins on session_id',
  'count':  'counting needs a windowed count that writes its result back as an action',
  'sum':    'sums need a windowed aggregate that writes its result back as an action',
  'next':   'nothing between is absence of every other action, which needs a timer',
  'once':   'every later action matches: a partial match is not used up'
};
var AGP_KEYWORDS = ['define', 'pattern', 'then', 'or', 'where', 'and', 'within', 'as', 'times', 'all', 'no', 'not', 'across', 'count', 'sum', 'next', 'once', 'more'];
var AGP_KEY = ['define', 'pattern', 'then', 'or', 'where', 'and', 'within', 'as', 'times', 'all'];

function agpHas(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
function agpFail(kind, message) { var e = new Error(message); e.agp = kind; return e; }
function agpBad(m) { return agpFail('bad', m); }
function agpUnsupported(m) { return agpFail('unsupported', m); }
function agpStripColon(w) { return w.replace(/:+$/, ''); }

// a token is [kind, value, line]; kind is str, op, word or end
function agpLex(text) {
  var out = [], lines = String(text == null ? '' : text).split(/\r\n|\n|\r/);
  for (var i = 0; i < lines.length; i++) {
    var line = /^(?:"[^"]*"|[^#"]|"(?=[^"]*$))*/.exec(lines[i])[0];   // a # starts a comment, but not inside quotes
    var re = /"([^"]*)"|(!=|>=|<=|[=()<>,~])|([^\s()=!<>,~"]+)/g, m;
    while ((m = re.exec(line)) !== null) {
      if (m[1] !== undefined) out.push(['str', m[1], i + 1]);
      else if (m[2]) out.push(['op', m[2], i + 1]);
      else {
        var w = m[3], bare = agpStripColon(w);
        // a keyword may be written in capitals (the documented form) or in small letters
        if (bare === bare.toUpperCase() && bare !== bare.toLowerCase() && AGP_KEYWORDS.indexOf(bare.toLowerCase()) >= 0) w = w.toLowerCase();
        out.push(['word', w, i + 1]);
      }
    }
  }
  out.push(['end', '', 0]);
  return out;
}

function agpSeconds(tok, ln) {
  var m = /^(\d+)(s|m|h)$/.exec(tok);
  if (!m) throw agpBad('line ' + ln + ': a time is like 90s or 10m, not "' + tok + '"');
  var s = parseInt(m[1], 10) * (m[2] === 's' ? 1 : m[2] === 'm' ? 60 : 3600);
  if (s > AGP_MAX_WINDOW) throw agpUnsupported('line ' + ln + ': WITHIN ' + tok + ' is longer than the 30 minutes the join keeps');
  return s;
}

function agpItem(action, name, ln) { return { type: 'item', action: action, name: name, tests: [], links: [], times: 1, times_within: 0, ln: ln }; }
function agpCopy(it) {
  var c = agpItem(it.action, it.name, it.ln);
  c.tests = it.tests.slice(); c.links = it.links.slice(); c.times = it.times; c.times_within = it.times_within;
  return c;
}

function AgpParser(text, defs) { this.t = agpLex(text); this.i = 0; this.defs = defs || {}; }
AgpParser.prototype.peek = function () { return this.t[this.i]; };
AgpParser.prototype.take = function () { this.i += 1; return this.t[this.i - 1]; };
AgpParser.prototype.word = function (w) { var p = this.peek(); return p[0] === 'word' && p[1] === w; };
AgpParser.prototype.isOp = function (o) { var p = this.peek(); return p[0] === 'op' && p[1] === o; };
AgpParser.prototype.name = function (what) {
  var tk = this.take(), k = tk[0], v = tk[1], ln = tk[2];
  if (k !== 'word') throw agpBad('line ' + ln + ': expected ' + what + ', found "' + v + '"');
  if (agpHas(AGP_NOT_YET, v)) throw agpUnsupported('line ' + ln + ': ' + v.toUpperCase() + ' is not supported yet: ' + AGP_NOT_YET[v]);
  return [v, ln];
};
AgpParser.prototype.time = function () { var x = this.name('a time'); return agpSeconds(x[0], x[1]); };
AgpParser.prototype.file = function () {
  var pats = [];
  while (this.peek()[0] !== 'end') {
    var a = this.name('"define" or "pattern"'), kw = a[0], ln = a[1];
    var nm = agpStripColon(this.name('a name')[0]);
    var nx = this.peek();
    if (nx[0] === 'word') {
      var bare = agpStripColon(nx[1]);
      if (bare === 'across' || bare === 'once') throw agpUnsupported('line ' + ln + ': ' + bare.toUpperCase() + ' is not supported yet: ' + AGP_NOT_YET[bare]);
    }
    if (kw === 'define') this.defs[nm] = this.item();
    else if (kw === 'pattern') pats.push([nm, this.seq(), ln]);
    else throw agpBad('line ' + ln + ': expected DEFINE or PATTERN, found "' + kw + '"');
  }
  return pats;
};
AgpParser.prototype.seq = function () {            // steps: [within_s, [branch, ...]]
  var steps = [[0, this.step()]];
  while (this.word('then')) {
    this.take(); var w = 0;
    if (this.word('within')) { this.take(); w = this.time(); }
    if (agpHas(AGP_NOT_YET, this.peek()[1])) this.name('');
    steps.push([w, this.step()]);
  }
  return { type: 'seq', steps: steps };
};
AgpParser.prototype.step = function () {
  var br = [this.branch()];
  while (this.word('or')) { this.take(); br.push(this.branch()); }
  return br;
};
AgpParser.prototype.branch = function () {
  if (this.isOp('(')) { this.take(); var q = this.seq(); this.close(); return q; }
  if (this.word('all')) {
    this.take(); this.open(); var items = [this.item()];
    while (this.isOp(',')) { this.take(); items.push(this.item()); }
    this.close(); var w = 0;
    if (this.word('within')) { this.take(); w = this.time(); }
    return { type: 'all', items: items, within: w };
  }
  return this.item();
};
AgpParser.prototype.open = function () { var tk = this.take(); if (tk[0] !== 'op' || tk[1] !== '(') throw agpBad('expected "("'); };
AgpParser.prototype.close = function () {
  var tk = this.take();
  if (tk[0] !== 'op' || tk[1] !== ')') throw agpBad('line ' + tk[2] + ': expected ")", found "' + tk[1] + '"');
};
AgpParser.prototype.item = function () {
  var a = this.name('an action'), nm = a[0], ln = a[1];
  if (AGP_KEY.indexOf(nm) >= 0) throw agpBad('line ' + ln + ': expected an action, found the keyword "' + nm + '"');
  var it = agpHas(this.defs, nm) ? agpCopy(this.defs[nm]) : agpItem(nm, nm, ln);
  it.name = nm; it.ln = ln;
  if (this.word('as')) { this.take(); it.name = this.name('a name')[0]; }
  if (this.word('where')) {
    this.take(); this.test(it);
    while (this.word('and')) { this.take(); this.test(it); }
  }
  if (this.word('times')) {
    this.take(); var b = this.name('a number'), n = b[0], ln2 = b[1];
    if (!/^\d+$/.test(n) || parseInt(n, 10) < 1) throw agpBad('line ' + ln2 + ': times needs a number');
    if (this.word('or') && this.t[this.i + 1][1] === 'more') throw agpUnsupported('line ' + ln2 + ': TIMES ' + n + ' OR MORE is counting: ' + AGP_NOT_YET.count);
    if (parseInt(n, 10) > 4) throw agpUnsupported('line ' + ln2 + ': TIMES ' + n + ' would match every combination; more than 4 needs counting: ' + AGP_NOT_YET.count);
    it.times = parseInt(n, 10);
    if (this.word('within')) { this.take(); it.times_within = this.time(); }
  }
  return it;
};
AgpParser.prototype.test = function (it) {
  var a = this.name('a fact'), fact = a[0], ln = a[1];
  var o = this.take(), op = o[1];
  if (o[0] !== 'op' || (op !== '=' && op !== '!='))
    throw agpUnsupported('line ' + ln + ': a condition is "fact = value" or "fact != value". For "' + op + '", set a fact in step 1 that holds the answer');
  var x = this.take(), k = x[0], v = x[1];
  if (k === 'word' && v.indexOf('.') >= 0 && !/^[\d.]+$/.test(v)) {
    if (op !== '=') throw agpUnsupported('line ' + ln + ': a link is "fact = name.fact"; "!=" between two actions is not supported');
    var dot = v.indexOf('.');
    it.links.push([fact, v.slice(0, dot), v.slice(dot + 1), ln]);
  } else if (k === 'word' || k === 'str') it.tests.push(fact + op + v);
  else throw agpBad('line ' + ln + ': expected a value after ' + op);
};

function agpPermutations(items) {                  // in the order of their places, as itertools.permutations gives them
  if (items.length <= 1) return [items.slice()];
  var out = [];
  for (var i = 0; i < items.length; i++) {
    var rest = items.slice(0, i).concat(items.slice(i + 1)), sub = agpPermutations(rest);
    for (var j = 0; j < sub.length; j++) out.push([items[i]].concat(sub[j]));
  }
  return out;
}

// Every way through a node, as lists of [item, within_s].
function agpPaths(node, firstWithin) {
  var i, j, out;
  if (node.type === 'item') {
    out = [[node, firstWithin]];
    for (i = 1; i < node.times; i++) out.push([node, node.times_within]);
    return [out];
  }
  if (node.type === 'all') {
    return agpPermutations(node.items).map(function (p) {
      return p.map(function (it, n) { return [it, n === 0 ? firstWithin : node.within]; });
    });
  }
  out = [[]];
  for (i = 0; i < node.steps.length; i++) {
    var w = node.steps[i][0], step = node.steps[i][1], alts = [];
    for (j = 0; j < step.length; j++) alts = alts.concat(agpPaths(step[j], i === 0 ? firstWithin : w));
    var next = [];
    for (var a = 0; a < out.length; a++) for (var b = 0; b < alts.length; b++) next.push(out[a].concat(alts[b]));
    out = next;
  }
  return out;
}

function agpCompilePattern(name, seq, warnings, known) {
  // 1. a prefix tree: each node is a state, each edge a transition
  var uid = 0, root = { kids: {}, id: 0, uid: 0 }, order = [], byuid = { 0: root };
  var paths = agpPaths(seq, 0), unlinked = false, said = {};
  for (var p = 0; p < paths.length; p++) {
    var path = paths[p], node = root, seen = {}, seenNames = [], anyLink = false;
    for (var pos = 0; pos < path.length; pos++) {
      var it = path[pos][0], within = path[pos][1], final = pos === path.length - 1, links = [];
      for (var l = 0; l < it.links.length; l++) {
        var lk = it.links[l];
        if (!agpHas(seen, lk[1])) throw agpBad('pattern ' + name + ', line ' + lk[3] + ': "' + lk[1] + '.' + lk[2] + '" names no earlier action. Earlier here: ' + (seenNames.join(', ') || 'none'));
        links.push([lk[0], seen[lk[1]].uid, lk[2]]);
        anyLink = true;
      }
      agpCheckNames(it, known, warnings, said);
      var key = JSON.stringify([it.action, it.tests, within, links, final]);
      if (!agpHas(node.kids, key)) {
        uid += 1;
        var kid = { kids: {}, id: null, uid: uid, final: final, key: key, parent: node, action: it.action, tests: it.tests.slice(), within: within, links: links };
        node.kids[key] = kid; order.push(kid); byuid[uid] = kid;
      }
      node = node.kids[key];
      if (!agpHas(seen, it.name)) seenNames.push(it.name);
      seen[it.name] = node;
    }
    if (path.length > 1 && !anyLink) unlinked = true;
  }
  if (unlinked) warnings.push('pattern ' + name + ': its actions have no link between them, so every start pairs with every later action');
  // 2. number the states: 0 is the start, the states on the way in order, the matches last
  var n = 0, i, k;
  for (i = 0; i < order.length; i++) if (!order[i].final) { n += 1; order[i].id = n; }
  var used = {};                                    // (from, to, action) is the row's key
  for (i = 0; i < order.length; i++) {
    k = order[i]; var frm = k.parent.id;
    if (k.final) {
      var to = n + 1;
      while (agpHas(used, frm + '|' + to + '|' + k.action) && used[frm + '|' + to + '|' + k.action] !== k.key) to += 1;
      k.id = to;
    }
    used[frm + '|' + k.id + '|' + k.action] = k.key;
  }
  var rows = [], have = {};
  for (i = 0; i < order.length; i++) {
    k = order[i]; var from = k.parent.id;
    var link = k.links.map(function (x) { var st = byuid[x[1]].id; return st === from ? x[0] + '=' + x[2] : x[0] + '=' + st + '.' + x[2]; });
    var row = { pattern: name, from_state: from, to_state: k.id, final: k.final, action: k.action, needs: k.tests, within_s: k.within, link: link };
    var js = JSON.stringify(row);
    if (!agpHas(have, js)) { have[js] = 1; rows.push(row); }
  }
  if (rows.length > AGP_MAX_ROWS) throw agpUnsupported('pattern ' + name + ' compiles to ' + rows.length + ' rows; the limit is ' + AGP_MAX_ROWS + '. ALL and OR multiply the rows');
  return rows;
}

// Names that step 1 does not make are warnings: the user may define them next.
function agpCheckNames(it, known, warnings, said) {
  if (!known) return;
  function warn(key, text) { if (!agpHas(said, key)) { said[key] = 1; warnings.push(text); } }
  if (!agpHas(known, 'action:' + it.action) && !agpHas(known, 'group:' + it.action))
    warn('a:' + it.action, 'line ' + it.ln + ': no step 1 definition makes the action or group "' + it.action + '"');
  var facts = it.tests.map(function (t) { return t.slice(0, t.indexOf(t.indexOf('!=') > 0 ? '!=' : '=')); })
    .concat(it.links.map(function (x) { return x[0]; }), it.links.map(function (x) { return x[2]; }));
  for (var i = 0; i < facts.length; i++)
    if (!agpHas(known, 'fact:' + facts[i])) warn('f:' + facts[i], 'line ' + it.ln + ': no extraction rule sets the fact "' + facts[i] + '"');
}

function agpCompile(text, defines, known) {
  var warnings = [], rows = [], names = [];
  try {
    var defs = {};
    if (defines) new AgpParser(defines, defs).file();
    var set = null;
    if (known && known.length) { set = {}; for (var i = 0; i < known.length; i++) set[known[i]] = 1; }
    var pats = new AgpParser(text, defs).file();
    for (var p = 0; p < pats.length; p++) {
      if (names.indexOf(pats[p][0]) >= 0) throw agpBad('line ' + pats[p][2] + ': the pattern "' + pats[p][0] + '" is written twice');
      names.push(pats[p][0]);
      rows = rows.concat(agpCompilePattern(pats[p][0], pats[p][1], warnings, set));
    }
    return { ok: true, error: '', kind: '', patterns: names, rows: rows, warnings: warnings };
  } catch (e) {
    if (e && e.agp) return { ok: false, error: e.message, kind: e.agp, patterns: [], rows: [], warnings: [] };
    return { ok: false, error: 'the compiler failed: ' + String(e && e.message || e), kind: 'bad', patterns: [], rows: [], warnings: [] };
  }
}

// The function of the server: one answer per row.
function ag_compile(texts, defines, knowns) {
  return texts.map(function (text, i) {
    return JSON.stringify(agpCompile(text, defines ? defines[i] : '', knowns ? knowns[i] : null));
  });
}
$$
