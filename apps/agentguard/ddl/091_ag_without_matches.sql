-- Generated from udf/ag_match.js by `make udf`. Edit the source, not this file.
CREATE OR REPLACE FUNCTION ag_without_matches(texts array(string), patterns array(string))
RETURNS array(string)
LANGUAGE JAVASCRIPT AS $$
// Matching against lists that are data (timeplus-io/apps#117): the patterns and globs of a rule
// are rows of agentguard_rule_config, read by the rule's view at run time.
//
//   ag_match_any(text, patterns)       -> the first pattern that matches the text, or ''
//   ag_find_in(texts, patterns)        -> [text, pattern] of the first text a pattern matches
//   ag_without_matches(texts, patterns) -> the texts no pattern matches (a rule's exceptions)
//   ag_glob_find(paths, globs)         -> [path, glob] of the first path a glob matches
//
// A pattern is a JavaScript regular expression, case sensitive unless it starts with `(?i)`. One
// that does not compile matches nothing: a bad value saved in the settings can not stop a rule.
// Source of ddl/086, 087, 088 and 091 (`make udf`).

var AG_RE_CACHE = {};
function agRegex(p) {
  if (Object.prototype.hasOwnProperty.call(AG_RE_CACHE, p)) return AG_RE_CACHE[p];
  var re = null, flags = '', body = p;
  if (body.slice(0, 4) === '(?i)') { flags = 'i'; body = body.slice(4); }
  try { if (body !== '') re = new RegExp(body, flags); } catch (e) { re = null; }
  AG_RE_CACHE[p] = re;
  return re;
}

function agFirstMatch(text, patterns) {
  if (!text || !patterns) return '';
  for (var i = 0; i < patterns.length; i++) {
    var re = agRegex(patterns[i]);
    if (re && re.test(text)) return patterns[i];
  }
  return '';
}

function ag_match_any(texts, lists) {
  return texts.map(function (t, i) { return agFirstMatch(t, lists[i]); });
}

// The first text that one of the patterns matches, with that pattern: [text, pattern], or ['', ''].
function ag_find_in(textLists, lists) {
  return textLists.map(function (ts, i) {
    for (var k = 0; k < ts.length; k++) { var m = agFirstMatch(ts[k], lists[i]); if (m) return [ts[k], m]; }
    return ['', ''];
  });
}

// The texts that none of the patterns matches: what is left after a rule's exceptions.
function ag_without_matches(textLists, lists) {
  return textLists.map(function (ts, i) {
    if (!lists[i] || !lists[i].length) return ts;
    return ts.filter(function (t) { return agFirstMatch(t, lists[i]) === ''; });
  });
}

// A path as rules compare it: the home directory, however it is written, becomes `~`.
function agNormPath(p) {
  return String(p).replace(/^(\$\{?HOME\}?|\/Users\/[^\/]+|\/home\/[^\/]+|\/root)(?=\/|$)/, '~').replace(/\/{2,}/g, '/');
}

// `~/.ssh/*` and `/etc/*` match from the start of the path; `.env*` and `*.pem` match the file
// name; `.git/hooks/*` matches those last parts of any path. `*` stays inside one part, `**`
// crosses them, and a glob that ends in `/` covers everything below. Letter case is ignored.
var AG_GLOB_CACHE = {};
function agGlob(g) {
  if (Object.prototype.hasOwnProperty.call(AG_GLOB_CACHE, g)) return AG_GLOB_CACHE[g];
  var s = agNormPath(g.trim()), re = null;
  if (s) {
    var body = '';
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (c === '*') { if (s[i + 1] === '*') { body += '.*'; i++; } else body += '[^/]*'; }
      else if (c === '?') body += '[^/]';
      else body += c.replace(/[.+^()|[\]{}\\]/, '\\' + c).replace('$', '\\x24');
    }
    if (s[s.length - 1] === '/') body += '.*';
    var anchored = s[0] === '/' || s[0] === '~';
    try { re = new RegExp((anchored ? '^' : '(^|/)') + body + '/?' + String.fromCharCode(36), 'i'); } catch (e) { re = null; }
  }
  AG_GLOB_CACHE[g] = re;
  return re;
}

// The first path that one of the globs matches, with that glob: [path, glob], or ['', ''].
function ag_glob_find(pathLists, globLists) {
  return pathLists.map(function (paths, i) {
    var globs = globLists[i];
    for (var g = 0; g < globs.length; g++) {
      var re = agGlob(globs[g]);
      if (!re) continue;
      for (var k = 0; k < paths.length; k++) if (re.test(agNormPath(paths[k]))) return [paths[k], globs[g]];
    }
    return ['', ''];
  });
}
$$
