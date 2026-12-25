// ag_fit(kinds, texts, rows) -> JSON [[kind, name, value, needs, matched_by, part], ...]
//
// Which definition rows fit the parts of an event (step 1 of the rule framework). One answer per row and part that fit.
//   kinds, texts  the parts of the event (mv_call): what each one is, and its text
//   rows          the rows of agentguard_vocab with kind action or fact, one per line:
//                 "kind<TAB>name<TAB>part<TAB>op<TAB>value<TAB>gives<TAB>needs"
// value: for an action its kind; for a fact its value: what `gives` says, the part's own text when `gives` is empty,
//        or, when it is $1, every piece the pattern captures (at most 200, one answer each).
// part:  the number of the part, from 1.
//
// How a value is written, by op:
//   any       every text                              is, has, starts   the whole text, a piece of it (any letter case), its beginning
//   matches   a JavaScript regular expression, any letter case when it starts with (?i)
//   command   the first words of a command (`gh issue comment`); options, each with its value, may stand between two of them, sudo before them
//   path      a file as a glob (`~/.ssh/id_*`, `.claude/hooks/**`)
//   host      a host and what is under it (`example.com`), or a range of addresses (`10.*`)
// A value that is not a regular expression matches nothing: it can not stop the view.
// Uses agRegex, agGlob and agNormPath (ag_match.js), agInsPrefixAt (ag_installs.js).

var AGF_KEY = null, AGF = null, AGF_MAX = 200;
function agfRows(text) {                       // the rows by the part they look at; kept until a change is saved
  if (text === AGF_KEY) return AGF;
  var by = {}, lines = text ? text.split('\n') : [];
  for (var i = 0; i < lines.length; i++) {
    var r = lines[i].split('\t');
    if (r.length > 6) (by[r[2]] = by[r[2]] || []).push({ kind: r[0], name: r[1], op: r[3], value: r[4], low: r[4].toLowerCase(), gives: r[5], needs: r[6], by: r[2] + ' ' + r[3] + ' ' + r[4] });
  }
  AGF_KEY = text; AGF = by; return by;
}

function agfHost(h, v) {
  h = h.toLowerCase();
  if (/^[\d.]+\*$/.test(v)) return /^\d+\.\d+\.\d+\.\d+$/.test(h) && h.indexOf(v.slice(0, -1)) === 0;   // 10.example.com is not in 10.*
  if (v.slice(0, 2) === '*.') v = v.slice(2);
  return h === v || h.slice(-(v.length + 1)) === '.' + v;
}

function agfFits(r, t) {
  switch (r.op) {
    case 'any': return true;
    case 'is': return t === r.value;
    case 'has': return t.toLowerCase().indexOf(r.low) >= 0;
    case 'starts': return t.indexOf(r.value) === 0;
    case 'matches': var re = agRegex(r.value); return !!re && re.test(t);
    case 'command': return !!agInsPrefixAt(t.replace(/^sudo /, ''), r.value);
    case 'path': var g = agGlob(r.value); return !!g && g.test(agNormPath(t));
    case 'host': return agfHost(t, r.low);
  }
  return false;
}

var AGF_ALL = {};
function agfPieces(p, t) {                     // every piece: the first group, or the whole match when there is no group
  var re = AGF_ALL[p], one = agRegex(p), out = [], m;
  if (!one) return out;
  if (!re) re = AGF_ALL[p] = new RegExp(one.source, one.flags + 'g');
  re.lastIndex = 0;
  while (out.length < AGF_MAX && (m = re.exec(t))) {
    var x = m.length > 1 && m[1] !== undefined ? m[1] : m[0];
    if (x && out.indexOf(x) < 0) out.push(x);
    if (m[0] === '') re.lastIndex++;
  }
  return out;
}

function agFit(kinds, texts, rows) {
  var by = agfRows(rows), out = [];
  for (var p = 0; p < kinds.length; p++) {
    var list = by[kinds[p]] || [], t = texts[p];
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (r.kind === 'fact' && r.gives === '$1') {
        var x = agfPieces(r.value, t); for (var k = 0; k < x.length; k++) out.push(['fact', r.name, x[k], r.needs, r.by, p + 1]);
      } else if (agfFits(r, t)) out.push([r.kind, r.name, r.kind === 'fact' && r.gives === '' ? t.slice(0, 2000) : r.gives, r.needs, r.by, p + 1]);
    }
  }
  return out;
}

function ag_fit(kinds, texts, rows) {
  return kinds.map(function (k, i) { try { return JSON.stringify(agFit(k, texts[i], rows[i])); } catch (e) { return '[]'; } });
}
