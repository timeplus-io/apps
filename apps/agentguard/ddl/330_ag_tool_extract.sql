-- Generated from udf/ag_tool_extract.js by `make udf`. Edit the source, not this file.
CREATE OR REPLACE FUNCTION ag_tool_extract(tool_name string, tool_input string, tool_result string, conf array(string))
RETURNS string
LANGUAGE JAVASCRIPT AS $$
// ag_tool_extract(tool_name, tool_input, tool_result) -> JSON string
//
// The one place where a tool call of any agent becomes the fields the detection rules read
// (timeplus-io/apps#117). Nothing here looks at the tool's name to decide what to extract:
// parameters are found by their shape, so a tool nobody has seen before is still checked.
//
// - `command`, `url`, `file_paths`, `content`, `tool_args_flat`: from the tool input, whether it is
//   Claude Code's array form `[{"command": …}]`, Codex's object form `{"command": …}`, an argv array
//   `["bash", "-lc", "…"]`, or a bare string (a command, or an apply_patch body).
// - `cmd_*`: the shell command parsed into the programs that actually run. A call is usually a
//   chain (`cd x && … | …`), so rules match on segments and pipes, never on the first word.
// - `result_text`: the tool result with images and other base64 payloads taken out.
//
// This file is the source of ddl/330_ag_tool_extract.sql (`make udf` writes it; a unit test fails
// when the two drift). It runs in Timeplus's V8 and in Node for the tests, so it uses no imports,
// no exports, and never the two-dollar sequence that ends the SQL function body.

var AG_MAX_DEPTH = 3;
var AG_MAX_SEGMENTS = 200;
var AG_MAX_TEXT = 60000;

var AG_SHELLS = { sh: 1, bash: 1, zsh: 1, dash: 1, ksh: 1, fish: 1, ash: 1 };
var AG_INTERPRETERS = { python: 1, node: 1, ruby: 1, perl: 1, php: 1, deno: 1, bun: 1, osascript: 1, pwsh: 1, powershell: 1 };
var AG_KEYWORDS_DROP = { 'if': 1, 'then': 1, 'else': 1, 'elif': 1, 'do': 1, 'while': 1, 'until': 1, '!': 1, '{': 1, '}': 1, 'fi': 1, 'done': 1, 'esac': 1 };
var AG_KEYWORDS_SKIP = { 'for': 1, 'case': 1, 'select': 1, 'function': 1 };
// Programs whose `a/b` arguments are refs, images or packages, not files.
var AG_NO_REL_PATH = { git: 1, gh: 1, docker: 1, podman: 1, npm: 1, npx: 1, pnpm: 1, yarn: 1, bun: 1, bunx: 1, pip: 1, uv: 1, uvx: 1, go: 1, cargo: 1, brew: 1, kubectl: 1, helm: 1 };
// Programs whose own arguments name files they write.
var AG_WRITERS = { tee: 1, touch: 1, rm: 1, mv: 1, cp: 1, install: 1, ln: 1, chmod: 1, chown: 1, mkdir: 1, truncate: 1, shred: 1, rmdir: 1, unlink: 1 };

// ---------------------------------------------------------------------------------------------
// Shell tokenizer
// ---------------------------------------------------------------------------------------------

// Reads a balanced `( … )` starting after the opening parenthesis at `i`. Returns [inner, next].
function agReadParens(s, i) {
  var depth = 1, start = i, n = s.length;
  while (i < n) {
    var c = s[i];
    if (c === '\\') { i += 2; continue; }
    if (c === "'") { var e = s.indexOf("'", i + 1); i = e < 0 ? n : e + 1; continue; }
    if (c === '"') {
      i++;
      while (i < n && s[i] !== '"') { if (s[i] === '\\') i++; i++; }
      i++; continue;
    }
    if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') {     // a heredoc body is text: skip it whole
      var h = agHeredocEnd(s, i);
      if (h > 0) { i = h; continue; }
    }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return [s.slice(start, i), i + 1]; }
    i++;
  }
  return [s.slice(start), n];
}

// For `<<EOF` at `i`: the index of the line break that ends its terminator line, or -1.
function agHeredocEnd(s, i) {
  var m = /^<<(-?)[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([A-Za-z_][\w.-]*))/.exec(s.slice(i, i + 200));
  if (!m) return -1;
  var delim = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4];
  var at = s.indexOf('\n', i);
  while (at >= 0) {
    var next = s.indexOf('\n', at + 1);
    var line = next < 0 ? s.slice(at + 1) : s.slice(at + 1, next);
    if ((m[1] ? line.replace(/^\t+/, '') : line) === delim) return next < 0 ? s.length : next;
    at = next;
  }
  return -1;
}

function agTokenize(src, st) {
  var toks = [], n = src.length, i = 0;
  var w = null;            // the word being built
  var pending = [];        // heredocs waiting for the end of the line
  function word() {
    if (!w) w = { t: 'w', v: '', raw: '', q: false, bare: false, dyn: false, esc: false, subs: [], psub: false };
    return w;
  }
  function endWord() { if (w) { toks.push(w); w = null; } }
  function readHeredocs() {
    for (var k = 0; k < pending.length; k++) {
      var h = pending[k], body = [];
      while (i < n) {
        var nl = src.indexOf('\n', i);
        var line = nl < 0 ? src.slice(i) : src.slice(i, nl);
        i = nl < 0 ? n : nl + 1;
        if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) break;
        body.push(line);
      }
      h.tok.body = body.join('\n');
    }
    pending = [];
  }
  while (i < n) {
    var c = src[i], d = src[i + 1];
    if (c === ' ' || c === '\t' || c === '\r') { endWord(); i++; continue; }
    if (c === '\n') { endWord(); toks.push({ t: 'op', v: '\n' }); i++; if (pending.length) readHeredocs(); continue; }
    if (c === '#' && !w) { var e0 = src.indexOf('\n', i); i = e0 < 0 ? n : e0; continue; }
    if (c === '\\') {
      if (d === '\n') { i += 2; continue; }
      var ww = word();
      if (d !== undefined) { ww.v += d; ww.raw += c + d; if (/[A-Za-z0-9]/.test(d)) ww.esc = true; else ww.bare = true; }
      i += 2; continue;
    }
    if (c === "'" || (c === '$' && d === "'")) {
      var from = c === '$' ? i + 2 : i + 1;
      var e1 = src.indexOf("'", from);
      if (e1 < 0) { st.ok = false; e1 = n; }
      var w1 = word(); w1.v += src.slice(from, e1); w1.raw += src.slice(i, e1 + 1); w1.q = true;
      i = e1 + 1; continue;
    }
    if (c === '"') {
      var w2 = word(), j = i + 1; w2.q = true;
      while (j < n && src[j] !== '"') {
        var cj = src[j];
        if (cj === '\\' && j + 1 < n) { w2.v += src[j + 1]; j += 2; continue; }
        if (cj === '$' && src[j + 1] === '(' && src[j + 2] !== '(') {
          var r = agReadParens(src, j + 2); w2.subs.push(r[0]); w2.v += '$(' + r[0] + ')'; w2.dyn = true; j = r[1]; continue;
        }
        if (cj === '`') {
          var e2 = src.indexOf('`', j + 1); if (e2 < 0) e2 = n;
          w2.subs.push(src.slice(j + 1, e2)); w2.v += src.slice(j, e2 + 1); w2.dyn = true; j = e2 + 1; continue;
        }
        if (cj === '$') w2.dyn = true;
        w2.v += cj; j++;
      }
      if (j >= n) st.ok = false;
      w2.raw += src.slice(i, j + 1);
      i = j + 1; continue;
    }
    if (c === '`') {
      var e3 = src.indexOf('`', i + 1);
      if (e3 < 0) { st.ok = false; e3 = n; }
      var w3 = word(); w3.subs.push(src.slice(i + 1, e3)); w3.v += src.slice(i, e3 + 1); w3.raw += src.slice(i, e3 + 1); w3.dyn = true; w3.bare = true;
      i = e3 + 1; continue;
    }
    if (c === '$' && d === '(') {
      var w4 = word(); w4.dyn = true; w4.bare = true;
      if (src[i + 2] === '(') {       // arithmetic: no command inside
        var e4 = src.indexOf('))', i + 3); if (e4 < 0) e4 = n - 2;
        w4.v += src.slice(i, e4 + 2); w4.raw += src.slice(i, e4 + 2); i = e4 + 2; continue;
      }
      var r4 = agReadParens(src, i + 2);
      w4.subs.push(r4[0]); w4.v += '$(' + r4[0] + ')'; w4.raw += src.slice(i, r4[1]); i = r4[1]; continue;
    }
    if (c === '$' && d === '{') {
      var e5 = src.indexOf('}', i + 2); if (e5 < 0) e5 = n - 1;
      var w5 = word(); w5.dyn = true; w5.bare = true; w5.v += src.slice(i, e5 + 1); w5.raw += src.slice(i, e5 + 1); i = e5 + 1; continue;
    }
    if (c === '$') { var w6 = word(); w6.dyn = true; w6.bare = true; w6.v += c; w6.raw += c; i++; continue; }
    if ((c === '<' || c === '>') && d === '(') {     // process substitution
      var r7 = agReadParens(src, i + 2);
      var w7 = word(); w7.subs.push(r7[0]); w7.psub = true; w7.dyn = true; w7.v += c + '(' + r7[0] + ')'; w7.raw += src.slice(i, r7[1]); i = r7[1]; continue;
    }
    if (c === '(' && d === ')' && w && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(w.v) && !w.q) {   // name() { … }
      w = null; i += 2; continue;
    }
    if (c === '&' && d === '&') { endWord(); toks.push({ t: 'op', v: '&&' }); i += 2; continue; }
    if (c === '|' && d === '|') { endWord(); toks.push({ t: 'op', v: '||' }); i += 2; continue; }
    if (c === '|') { endWord(); toks.push({ t: 'op', v: '|' }); i += (d === '&' ? 2 : 1); continue; }
    if (c === ';') { endWord(); toks.push({ t: 'op', v: ';' }); i += (d === ';' ? 2 : 1); continue; }
    if (c === '&' && d === '>') { endWord(); toks.push({ t: 'redir', v: src[i + 2] === '>' ? '>>' : '>' }); i += (src[i + 2] === '>' ? 3 : 2); continue; }
    if (c === '&') { endWord(); toks.push({ t: 'op', v: '&' }); i++; continue; }
    if (c === '(' || c === ')') { endWord(); toks.push({ t: 'op', v: c }); i++; continue; }
    if (c === '>' || c === '<') {
      if (w && /^[0-9]+$/.test(w.v) && !w.q) w = null;   // the file descriptor of `2>`
      endWord();
      if (c === '<' && d === '<' && src[i + 2] === '<') { toks.push({ t: 'redir', v: '<<<' }); i += 3; continue; }
      if (c === '<' && d === '<') {
        var strip = src[i + 2] === '-';
        var m = /^[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([^\s;&|<>()]+))/.exec(src.slice(i + (strip ? 3 : 2)));
        if (!m) { st.ok = false; i += 2; continue; }
        var ht = { t: 'heredoc', body: '', quoted: m[1] !== undefined || m[2] !== undefined };
        toks.push(ht);
        pending.push({ tok: ht, delim: m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3], strip: strip });
        i += (strip ? 3 : 2) + m[0].length; continue;
      }
      if (c === '>' && d === '>') { toks.push({ t: 'redir', v: '>>' }); i += 2; continue; }
      if (d === '&') {                                   // `>&2`, `2>&1`: a descriptor, not a file
        var md = /^&[0-9-]+/.exec(src.slice(i + 1));
        if (md) { i += 1 + md[0].length; continue; }
        toks.push({ t: 'redir', v: c }); i += 2; continue;
      }
      if (c === '>' && d === '|') { toks.push({ t: 'redir', v: '>' }); i += 2; continue; }
      toks.push({ t: 'redir', v: c }); i++; continue;
    }
    var w8 = word(); w8.v += c; w8.raw += c; w8.bare = true; i++;
  }
  endWord();
  if (pending.length) readHeredocs();
  return toks;
}

// ---------------------------------------------------------------------------------------------
// Shell parser
// ---------------------------------------------------------------------------------------------

function agBasename(p) {
  var b = p.replace(/\/+$/, ''); var k = b.lastIndexOf('/');
  return k < 0 ? b : b.slice(k + 1);
}

// `/usr/bin/curl` -> curl, `python3.12` -> python, `pip3` -> pip.
function agNormProgram(raw) {
  var b = agBasename(raw).toLowerCase();
  var m = /^(python|pip|ruby|perl|php|node|lua)[0-9][0-9.]*$/.exec(b);
  if (m) return m[1];
  return b;
}

function agPathLike(v, program) {
  if (!v || v.length > 400 || /\s/.test(v) || /^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return false;
  if (/^-/.test(v)) return false;
  if (/^(~|\.{1,2}|\$\{?HOME\}?|\$\{?[A-Z_]+\}?)?\//.test(v)) return v.length > 1;
  if (/^~[\w.-]*$/.test(v) && v.length > 1) return true;
  if (/^\.[A-Za-z0-9_][\w.-]*$/.test(v)) return true;                       // dotfile
  if (/^[\w.@+-]+\.(env|pem|key|crt|p12|pfx|json|ya?ml|toml|lock|txt|md|sh|bash|zsh|py|js|mjs|ts|sql|cfg|conf|ini|plist|kdbx|sqlite|db|log|csv|xml|html?)$/i.test(v)) return true;
  if (!AG_NO_REL_PATH[program] && /^[\w.+-][\w.@+-]*(\/[\w.@+*-]+)+\/?$/.test(v)) return true;
  return false;
}

function agAddPath(st, p, write) {
  if (st.paths.indexOf(p) < 0 && st.paths.length < 200) st.paths.push(p);
  if (write && st.writes.indexOf(p) < 0 && st.writes.length < 200) st.writes.push(p);
}

function agParseShellInto(src, depth, st) {
  if (depth > AG_MAX_DEPTH) { st.ok = false; return []; }
  var toks = agTokenize(src, st);
  var siblings = [];     // the programs of this command line, in order, for the pipes
  var cur = { op: '', words: [], redirs: [], heredoc: null };
  var paren = 0;
  function flush(nextOp) {
    var seg = cur;
    cur = { op: nextOp, words: [], redirs: [], heredoc: null };
    if (!seg.words.length && !seg.redirs.length) return;
    var rec = agAnalyzeSegment(seg, depth, st);
    if (rec) siblings.push(rec);
    else if (seg.op !== '|') siblings.push(null);
  }
  for (var i = 0; i < toks.length; i++) {
    var t = toks[i];
    if (t.t === 'w') { cur.words.push(t); continue; }
    if (t.t === 'heredoc') { cur.heredoc = t; continue; }
    if (t.t === 'redir') {
      var tgt = toks[i + 1];
      if (tgt && tgt.t === 'w') { cur.redirs.push({ op: t.v, w: tgt }); i++; }
      continue;
    }
    // operator
    if (t.v === '(') { paren++; flush(cur.op || ''); continue; }
    if (t.v === ')') {
      if (paren > 0) { paren--; flush(''); }
      else { cur = { op: '', words: [], redirs: [], heredoc: null }; }   // `pattern)` of a case
      continue;
    }
    flush(t.v === '\n' ? ';' : t.v);
  }
  flush('');
  // Every ordered pair inside one pipeline: `curl … | tee f | sh` gives (curl, sh) too.
  var line = [];
  for (var k = 0; k <= siblings.length; k++) {
    var s = siblings[k];
    if (s && s.op === '|') { line.push(s); continue; }
    for (var a = 0; a < line.length; a++)
      for (var b = a + 1; b < line.length; b++) agAddPipe(st, line[a].program, line[b].program);
    if (line.length > 1 && st.pipelines.length < 50) {
      var texts = [];
      for (var c = 0; c < line.length; c++) texts.push(line[c].line);
      st.pipelines.push(texts.join(' | '));
    }
    line = s ? [s] : [];
  }
  return siblings;
}

function agAddPipe(st, a, b) {
  for (var i = 0; i < st.pipes.length; i++) if (st.pipes[i][0] === a && st.pipes[i][1] === b) return;
  if (st.pipes.length < 200) st.pipes.push([a, b]);
}

function agAnalyzeSegment(seg, depth, st) {
  var words = seg.words, i = 0, sudo = false, wrappers = [];
  var nested = [];        // command lines to parse after this segment is recorded
  function subsOf(w) { for (var k = 0; k < w.subs.length; k++) nested.push(w.subs[k]); }
  for (var r = 0; r < seg.redirs.length; r++) {
    var rd = seg.redirs[r];
    subsOf(rd.w);
    if (rd.op === '<<<') continue;
    agAddPath(st, rd.w.v, rd.op === '>' || rd.op === '>>');
  }
  function finishNested() { for (var k = 0; k < nested.length; k++) agParseShellInto(nested[k], depth + 1, st); }

  // 1. keywords, assignments and wrappers, until the word that names the program
  for (;;) {
    if (i >= words.length) { for (var k0 = 0; k0 < words.length; k0++) subsOf(words[k0]); finishNested(); return null; }
    var w = words[i], v = w.v;
    if (!w.q && AG_KEYWORDS_SKIP[v] === 1) { for (var k1 = 0; k1 < words.length; k1++) subsOf(words[k1]); finishNested(); return null; }
    if (!w.q && AG_KEYWORDS_DROP[v] === 1) { i++; continue; }
    if (/^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(w.raw)) {
      var eq = v.indexOf('=');
      if (st.env.length < 50) st.env.push(v.slice(0, eq).replace(/\+$/, ''));
      if (!w.subs.length && !w.psub) {
        st.vars[v.slice(0, eq)] = v.slice(eq + 1).replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, function (all, name) {
          return Object.prototype.hasOwnProperty.call(st.vars, name) ? st.vars[name] : all;
        });
      }
      i++; continue;
    }
    var p = w.q || w.dyn || w.esc ? '' : agBasename(v);
    if (p === 'sudo' || p === 'doas') {
      sudo = true; wrappers.push(p); i++;
      while (i < words.length && /^-/.test(words[i].v)) { i += /^-[ughpCDrtTU]$/.test(words[i].v) ? 2 : 1; }
      continue;
    }
    if (p === 'env') {
      wrappers.push(p); i++;
      while (i < words.length && (/^-/.test(words[i].v) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i].raw))) {
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i].raw) && st.env.length < 50) st.env.push(words[i].v.slice(0, words[i].v.indexOf('=')));
        i += /^-[uCS]$/.test(words[i].v) ? 2 : 1;
      }
      if (i >= words.length) { st_push(st, 'env', 'env', '', seg.op, depth, sudo); finishNested(); return { program: 'env', op: seg.op, line: 'env' }; }
      continue;
    }
    if (p === 'timeout') {
      wrappers.push(p); i++;
      while (i < words.length && /^-/.test(words[i].v)) { i += /^-[sk]$/.test(words[i].v) ? 2 : 1; }
      i++; continue;                                                  // the duration
    }
    if (p === 'nice' || p === 'ionice' || p === 'caffeinate' || p === 'stdbuf' || p === 'chrt' || p === 'taskset') {
      wrappers.push(p); i++;
      while (i < words.length && /^-/.test(words[i].v)) { i += /^-[ntwc]$/.test(words[i].v) ? 2 : 1; }
      continue;
    }
    if (p === 'time' || p === 'nohup' || p === 'setsid' || p === 'builtin' || p === 'exec' || p === 'command') {
      if (p === 'command' && words[i + 1] && /^-[vV]$/.test(words[i + 1].v)) break;   // a lookup
      wrappers.push(p); i++;
      while (i < words.length && /^-/.test(words[i].v)) { i += (p === 'exec' && words[i].v === '-a') ? 2 : 1; }
      continue;
    }
    if (p === 'xargs') {
      var j = i + 1;
      while (j < words.length && /^-/.test(words[j].v)) { j += /^-[InPLdEs]$/.test(words[j].v) ? 2 : 1; }
      if (j < words.length) { wrappers.push(p); i = j; continue; }
    }
    break;
  }

  // 2. the program
  var pw = words[i], args = words.slice(i + 1);
  var rawProgram = pw.v, program = agNormProgram(pw.v);
  if (pw.dyn && !pw.subs.length) {
    // `TOOL=/path/python; $TOOL x` runs python. A program glued from pieces (`$a$b`) is resolved
    // too, and still reported as not parsed: nobody writes that by accident.
    var whole = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(pw.v), unknown = false;
    var resolved = pw.v.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, function (all, name) {
      if (Object.prototype.hasOwnProperty.call(st.vars, name)) return st.vars[name];
      unknown = true; return all;
    });
    var prefixed = /^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?(\/[^$`]+)$/.exec(pw.v);     // $DIR/bin/tool
    if (resolved.indexOf('$') >= 0) unknown = true;
    if (unknown && prefixed) {
      program = agNormProgram(prefixed[1]);
    } else if (!unknown) {
      var first = resolved.trim().split(/\s+/);
      program = agNormProgram(first[0]);
      if (first.length > 1) args = first.slice(1).map(function (x) { return { v: x, raw: x, q: false, dyn: false, subs: [], psub: false }; }).concat(args);
      if (!whole && !prefixed) st.ok = false;
    } else st.ok = false;
  } else if (pw.dyn || pw.esc || pw.psub) st.ok = false;     // `s\udo`, `$(echo c)url`
  for (var b0 = 0; b0 <= i; b0++) subsOf(words[b0]);
  for (var a0 = 0; a0 < args.length; a0++) subsOf(args[a0]);

  if (program === 'cd' || program === 'pushd') {
    if (args.length && depth === 0) st.cwd = args[args.length - 1].v;
    finishNested(); return null;
  }

  var argText = [];
  for (var a1 = 0; a1 < args.length; a1++) argText.push(args[a1].v);
  var argStr = argText.join(' ');
  var hd = seg.heredoc;

  // 3. files named by the arguments
  for (var a2 = 0; a2 < args.length; a2++) {
    var aw = args[a2], av = aw.v;
    if (aw.q && /\s/.test(av)) continue;                // quoted text is data
    var eq2 = av.indexOf('=');
    if (eq2 > 0 && /^(-{1,2})?[A-Za-z][\w-]*=/.test(av)) av = av.slice(eq2 + 1);    // --file=/x, of=/dev/x
    if (agPathLike(av, program)) {
      // cp, mv, install and ln read their first paths and write the last one
      var copies = program === 'cp' || program === 'mv' || program === 'install' || program === 'ln';
      var write = (AG_WRITERS[program] === 1 && (!copies || a2 === args.length - 1)) || (program === 'dd' && /^of=/.test(aw.v)) ||
        (program === 'sed' && /(^| )-[a-zA-Z]*i/.test(argStr));
      agAddPath(st, av, write);
    }
  }

  // 4. nested command lines
  var isShell = AG_SHELLS[program] === 1, isInterp = AG_INTERPRETERS[program] === 1;
  var codeArg = -1;
  if (isShell) {
    for (var a3 = 0; a3 < args.length; a3++) {
      if (!args[a3].q && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(args[a3].v) && args[a3 + 1]) { nested.push(args[a3 + 1].v); codeArg = a3 + 1; break; }
    }
    if (codeArg < 0 && hd) { nested.push(hd.body); argStr = (argStr ? argStr + ' ' : '') + '<heredoc>'; }
  } else if (isInterp) {
    for (var a5 = 0; a5 < args.length; a5++) {
      if (!args[a5].q && /^-(c|e|-eval|-command|p|pe)$/.test(args[a5].v) && args[a5 + 1]) { agAddCode(st, args[a5 + 1].v); break; }
    }
    if (hd) { agAddCode(st, hd.body); argStr = (argStr ? argStr + ' ' : '') + '<heredoc>'; }
  } else if (program === 'eval') {
    nested.push(argStr);
  } else {
    if (hd && st.heredocs.length < 20) st.heredocs.push(hd.body.slice(0, AG_MAX_TEXT));   // data written somewhere
    // `docker exec c sh -c '…'`, `ssh host bash -lc '…'`, `su -c '…'`, `watch '…'`
    var found = false;
    for (var a6 = 0; a6 + 2 < args.length; a6++) {
      if (!args[a6].q && AG_SHELLS[agBasename(args[a6].v)] === 1 && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(args[a6 + 1].v)) {
        nested.push(args[a6 + 2].v); found = true; break;
      }
    }
    if (!found && (program === 'su' || program === 'runuser')) {
      for (var a7 = 0; a7 + 1 < args.length; a7++) if (args[a7].v === '-c') { nested.push(args[a7 + 1].v); found = true; break; }
    }
    if (!found && (program === 'ssh' || program === 'watch') && args.length) {
      var last = args[args.length - 1];
      if (last.q && /\s/.test(last.v)) nested.push(last.v);
    }
  }

  st_push(st, program, rawProgram, argStr, seg.op, depth, sudo);
  if (program === 'find' || program === 'fd') {
    for (var a10 = 0; a10 < args.length; a10++) {
      if (/^-(exec|execdir|ok|okdir|x|-exec)$/.test(args[a10].v)) {
        var sub2 = [];
        for (var a11 = a10 + 1; a11 < args.length && args[a11].v !== ';' && args[a11].v !== '+'; a11++) sub2.push(args[a11]);
        if (sub2.length) agAnalyzeSegment({ op: '', words: sub2, redirs: [], heredoc: null }, depth + 1, st);
      }
    }
  }
  var before = st.programs.length;
  finishNested();
  // `sh <(curl …)` and `curl … | sh` are the same thing: record it as a pipe.
  if (isShell) {
    for (var a12 = 0; a12 < args.length; a12++) {
      if (!args[a12].psub) continue;
      for (var q = before; q < st.programs.length; q++) agAddPipe(st, st.programs[q], program);
      if (st.programs.length > before && st.pipelines.length < 50) {
        var inner = [];
        for (var q2 = before; q2 < st.segments.length; q2++) inner.push(agLine(st.segments[q2].sudo, st.segments[q2].program, st.segments[q2].args));
        st.pipelines.push(inner.join(' | ') + ' | ' + program);
      }
    }
  }
  return { program: program, op: seg.op, line: agLine(sudo, program, argStr) };
}

function agLine(sudo, program, args) { return (sudo ? 'sudo ' : '') + program + (args ? ' ' + args : ''); }

function agAddCode(st, code) { if (st.code.length < 20) st.code.push(String(code).slice(0, AG_MAX_TEXT)); }

function st_push(st, program, rawProgram, args, op, depth, sudo) {
  if (st.segments.length >= AG_MAX_SEGMENTS) { st.ok = false; return; }
  st.segments.push({ program: program, raw_program: rawProgram, args: args.slice(0, 4000), op_before: op, depth: depth, sudo: sudo });
  st.programs.push(program);
}

function agParseShell(command) {
  var st = { ok: true, segments: [], programs: [], pipes: [], cwd: '', paths: [], writes: [], env: [], code: [], heredocs: [], vars: {}, pipelines: [] };
  try {
    if (command.length > 200000) st.ok = false;
    else agParseShellInto(command, 0, st);
  } catch (e) { st.ok = false; }
  return st;
}

// ---------------------------------------------------------------------------------------------
// Tool parameters, by shape
// ---------------------------------------------------------------------------------------------

// The argument names a tool call is read by. These are the defaults; ag_tool_extract takes the
// lists from the names of the rule framework (the action Call, forms arg_*; timeplus-io/apps#212).
var AG_ARGS_DEFAULT = {
  arg_command: ['command', 'cmd', 'commands', 'shell_command', 'bash_command'],
  arg_code: ['script', 'code', 'expression', 'js', 'javascript', 'function', 'source_code', 'python', 'query', 'sql'],
  arg_url: ['url', 'urls', 'href', 'uri', 'endpoint', 'link', 'base_url', 'webhook', 'webhook_url'],
  arg_path: ['path', 'paths', 'file', 'files', 'file_path', 'filepath', 'filename', 'file_name', 'target', 'target_file', 'dest', 'destination', 'source', 'notebook_path', 'directory', 'dir'],
  arg_cwd: ['cwd', 'workdir', 'working_directory'],
  arg_content: ['content', 'contents', 'text', 'body', 'new_string', 'new_str', 'patch', 'message', 'new_source', 'input', 'data', 'value', 'prompt', 'comment', 'title', 'description_body']
};
function agNameRe(names) {
  var alt = [];
  for (var i = 0; i < names.length; i++) if (names[i]) alt.push(String(names[i]).replace(/[.*+?^$}{()|[\]\\]/g, '\\$&'));
  return alt.length ? new RegExp('^(' + alt.join('|') + ')$', 'i') : /(?!)/;
}
var AG_KEY_COMMAND, AG_KEY_CODE, AG_KEY_URL, AG_KEY_PATH, AG_KEY_CWD, AG_KEY_CONTENT;

function agShellQuote(a) { return /^[A-Za-z0-9_@%+=:,.\/-]+$/.test(a) ? a : "'" + String(a).replace(/'/g, "'\\''") + "'"; }

// Takes images and other long base64 runs out of a text: they are not readable content, and a
// random run of letters matches short token patterns by chance.
function agCleanText(s) {
  if (!s) return '';
  s = String(s);
  if (s.length > 4000) {
    s = s.replace(/data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+\/=_-]{64,}/gi, '[base64 data]');
    s = s.replace(/[A-Za-z0-9+\/]{512,}={0,2}/g, '[base64 data]');
  } else {
    s = s.replace(/data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+\/=_-]{64,}/gi, '[base64 data]');
  }
  return s.length > AG_MAX_TEXT ? s.slice(0, AG_MAX_TEXT) : s;
}

function agUrls(text, out) {
  if (!text || out.length >= 50) return;
  var re = /\b(?:https?|wss?|ftp|ssh|git):\/\/[^\s'"<>`\\)\]}]+/gi, m;
  while ((m = re.exec(text)) && out.length < 50) {
    var u = m[0].replace(/[.,;:!?]+$/, '');
    if (out.indexOf(u) < 0) out.push(u);
  }
}

function agHost(u) {
  var m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@\/\s]*@)?(\[[^\]]+\]|[^\/:?#\s]+)/i.exec(u);
  return m ? m[1].toLowerCase() : '';
}

// `*** Update File: path` (apply_patch) and `+++ b/path` (unified diff)
function agPatchPaths(text, out) {
  var re = /^(?:\*\*\* (?:Add|Update|Delete) File: |\*\*\* Move to: |\+\+\+ b\/)(.+)$/gm, m;
  while ((m = re.exec(text)) && out.length < 200) { var p = m[1].trim(); if (out.indexOf(p) < 0) out.push(p); }
}

// A label for dashboards and triage, and a hint for what a tool may be. No rule depends on it: a
// tool this does not know is `other` and still has its command, URL, paths and content checked.
var AG_CATEGORY = {
  shell: ['bash', 'shell', 'exec', 'exec_command', 'run_terminal_cmd', 'terminal', 'local_shell', 'shell_command', 'run_command', 'bashoutput', 'killshell', 'process'],
  file_read: ['read', 'view', 'read_file', 'grep', 'glob', 'ls', 'list_dir', 'notebookread', 'search_files', 'list_files', 'view_image', 'lsp'],
  file_write: ['write', 'edit', 'multiedit', 'notebookedit', 'apply_patch', 'write_file', 'patch', 'str_replace_editor', 'create_file', 'edit_file'],
  web_fetch: ['webfetch', 'web_fetch', 'fetch', 'web_extract', 'http_request'],
  web_search: ['websearch', 'web_search', 'search_web'],
  agent_internal: ['task', 'agent', 'todowrite', 'todoread', 'todo', 'skill', 'exitplanmode', 'enterplanmode', 'askuserquestion', 'update_plan', 'memory', 'toolsearch', 'sendmessage', 'delegate_task', 'clarify', 'taskoutput', 'taskstop', 'spawn_agent', 'wait_agent', 'send_input', 'close_agent', 'request_user_input']
};
var AG_SHELLS_DEFAULT = AG_SHELLS, AG_INTERPRETERS_DEFAULT = AG_INTERPRETERS;
var AG_MCP_DEFAULT = [/^mcp__(.+?)__(.+)$/], AG_MCP_RE = AG_MCP_DEFAULT;   // every form in force, tried in turn

// Applies a configuration: the rows of agentguard_vocab in force, "key<TAB>value<TAB>form<TAB>text", as
// task_vocab_current writes them into agentguard_vocab_current.parse (timeplus-io/apps#212, #217). Three things are read from them:
//   action:call, forms arg_command, arg_code, arg_url, arg_path, arg_cwd, arg_content: the argument names
//   action:call, form mcp_name: how the name of an MCP tool is written (group 1 the server, group 2 the tool)
//   action:run, form program: the programs that run code; text 'shell' for one whose -c is a command line
// So a program added to Run is one list: it makes a call a Run, and its inline code is read. With rows, a
// list that has none is empty; with no rows at all (a test, a call by hand) the lists AgentGuard ships hold.
// The last configuration is kept, so a batch of rows with the same settings reads them once.
var AG_CONF_KEY = null;
function agConfigure(conf) {
  var key = conf ? conf.join('\n') : '';
  if (key === AG_CONF_KEY) return;
  AG_CONF_KEY = key;
  var l = {}, shells = {}, interps = {}, forms = [];
  if (conf) for (var i = 0; i < conf.length; i++) {
    var p = String(conf[i]).split('\t'), k = p[0], v = p[1] || '', form = p[2] || '', text = p[3] || '';
    if (v === '') continue;
    if (k === 'action:call') { if (form === 'mcp_name') forms.push(v); else if (form.slice(0, 4) === 'arg_') (l[form] = l[form] || []).push(v.toLowerCase()); }
    // a program the user added without a kind runs what it is given as code
    else if (k === 'action:run' && form === 'program') { if (text === 'shell') shells[v] = 1; else interps[v] = 1; }
  }
  function names(k) { return conf ? (l[k] || []) : AG_ARGS_DEFAULT[k]; }
  AG_KEY_COMMAND = agNameRe(names('arg_command'));
  AG_KEY_CODE = agNameRe(names('arg_code'));
  AG_KEY_URL = agNameRe(names('arg_url'));
  AG_KEY_PATH = agNameRe(names('arg_path'));
  AG_KEY_CWD = agNameRe(names('arg_cwd'));
  AG_KEY_CONTENT = agNameRe(names('arg_content'));
  AG_SHELLS = conf ? shells : AG_SHELLS_DEFAULT; AG_INTERPRETERS = conf ? interps : AG_INTERPRETERS_DEFAULT;
  AG_MCP_RE = AG_MCP_DEFAULT;
  if (conf) {
    AG_MCP_RE = [];   // no form: no tool name is read as one of an MCP server
    forms.sort();     // the roll-up gives them in no fixed order
    for (var m = 0; m < forms.length; m++) {
      try { AG_MCP_RE.push(new RegExp(forms[m])); } catch (e) { /* a pattern that does not compile is skipped */ }
    }
  }
}
agConfigure(null);
function agCategory(name, out) {
  var n = name.toLowerCase();
  for (var cat in AG_CATEGORY) if (AG_CATEGORY[cat].indexOf(n) >= 0) return cat;
  if (/computer[-_]?use|^computer$/.test(n)) return 'code_exec';
  if (/browser|chrome|playwright|puppeteer/.test(n)) return out.command_kind === 'code' ? 'code_exec' : 'browser';
  if (out.mcp_server) return out.command_kind === 'code' ? 'code_exec' : 'mcp_external';
  if (out.command_kind === 'shell') return 'shell';
  if (out.command_kind === 'code') return 'code_exec';
  if (out.content && out.file_paths.length) return 'file_write';
  if (out.url) return 'web_fetch';
  if (out.file_paths.length) return 'file_read';
  return 'other';
}

// The text of a tool result. Agents hand over a string, a JSON string, or JSON such as
// `[{"type": "text", "text": "…"}]` and `{"stdout": "…"}`. JSON is read into lines, `key: value`
// for the fields of an object, so that the text is what the tool printed (a line break is a line
// break, not the two characters `\n`) and a field name still stands before its value.
function agResultText(toolResult) {
  var res = toolResult === null || toolResult === undefined ? '' : String(toolResult);
  if (!/^\s*[\[{"]/.test(res)) return res;
  var parsed;
  try { parsed = JSON.parse(res); } catch (e) { return res; }
  var lines = [], budget = 400;
  (function walk(node, key, depth) {
    if (node === null || node === undefined || depth > 6 || budget <= 0) return;
    if (typeof node === 'string') {
      budget--;
      if (key === 'data' && /^[A-Za-z0-9+\/=_-]{64,}$/.test(node)) { lines.push('[base64 data]'); return; }
      lines.push(key && key !== 'text' && key !== 'content' && key !== 'stdout' && key !== 'output' && key !== 'result' ? key + ': ' + node : node);
      return;
    }
    if (typeof node !== 'object') { budget--; if (key) lines.push(key + ': ' + String(node)); return; }
    if (Array.isArray(node)) { for (var i = 0; i < node.length && i < 200; i++) walk(node[i], key, depth + 1); return; }
    for (var k in node) if (Object.prototype.hasOwnProperty.call(node, k)) walk(node[k], k, depth + 1);
  })(parsed, '', 0);
  return lines.join('\n');
}

function agExtract(toolName, toolInput, toolResult) {
  var out = {
    mcp_server: '', mcp_tool: '',
    command: '', command_kind: '', url: '', urls: [], url_hosts: [], file_paths: [], write_paths: [],
    content: '', tool_args_flat: '', result_text: '',
    cmd_programs: [], cmd_segments: [], cmd_seg_program: [], cmd_seg_raw: [], cmd_seg_args: [], cmd_seg_op: [], cmd_seg_depth: [], cmd_seg_sudo: [], cmd_lines: [], cmd_pipelines: [], cmd_pipes: [], cmd_cwd: '', cmd_env: [], cmd_code: [], cmd_parse_ok: true,
    tool_category: 'other'
  };
  var name = String(toolName || '');
  for (var mi = 0; mi < AG_MCP_RE.length; mi++) {
    var mm = AG_MCP_RE[mi].exec(name);
    if (mm && mm.length > 2) { out.mcp_server = mm[1] || ''; out.mcp_tool = mm[2] || ''; break; }
  }

  var commands = [], codes = [], contents = [], flat = [], pathKeys = [], cwdKey = '';
  var raw = toolInput === null || toolInput === undefined ? '' : String(toolInput);
  var parsed, isJson = false;
  if (/^\s*[\[{"]/.test(raw)) { try { parsed = JSON.parse(raw); isJson = true; } catch (e) { isJson = false; } }
  if (isJson && typeof parsed === 'string') {
    // a JSON string holding JSON (double-encoded input) or a bare command
    var inner = parsed; isJson = false; raw = inner;
    if (/^\s*[\[{]/.test(inner)) { try { parsed = JSON.parse(inner); isJson = true; } catch (e2) { isJson = false; } }
  }

  function leaf(key, val, depth) {
    if (val === null || val === undefined) return;
    if (typeof val === 'object') { walk(val, key, depth + 1); return; }
    var s = String(val);
    if (typeof val !== 'string') { if (flat.length < 100) flat.push(key + '=' + s); return; }
    if (AG_KEY_COMMAND.test(key)) { if (/^\s*\*\*\* Begin Patch/.test(s)) contents.push(s); else commands.push(s); }
    else if (AG_KEY_CODE.test(key)) codes.push(s);
    else if (AG_KEY_URL.test(key)) { if (out.urls.indexOf(s) < 0) out.urls.unshift(s); }
    else if (AG_KEY_PATH.test(key)) { pathKeys.push(s); }
    else if (AG_KEY_CWD.test(key)) { cwdKey = s; }
    else if (AG_KEY_CONTENT.test(key)) contents.push(s);
    else if (flat.length < 100) flat.push(key + '=' + s.slice(0, 4000));
    agUrls(s, out.urls);
  }
  function walk(node, key, depth) {
    if (depth > 6) return;
    if (Array.isArray(node)) {
      var allStr = node.length > 0;
      for (var i = 0; i < node.length; i++) if (typeof node[i] !== 'string') { allStr = false; break; }
      if (allStr && (key === '' || AG_KEY_COMMAND.test(key) || key === 'argv' || key === 'args') &&
          (key !== 'args' || AG_SHELLS[agBasename(node[0])] === 1)) {
        var joined = [];                                    // an argv: ["bash", "-lc", "…"]
        for (var j = 0; j < node.length; j++) joined.push(agShellQuote(node[j]));
        if (node.length === 2 && /^\s*\*\*\* Begin Patch/.test(node[1])) contents.push(node[1]);   // ["apply_patch", "*** Begin Patch…"]
        else commands.push(joined.join(' '));
        return;
      }
      for (var k = 0; k < node.length && k < 200; k++) leaf(key, node[k], depth);
      return;
    }
    for (var prop in node) if (Object.prototype.hasOwnProperty.call(node, prop)) leaf(prop, node[prop], depth);
  }

  if (isJson && parsed !== null && typeof parsed === 'object') walk(parsed, '', 0);
  else if (raw) {
    if (/^\*\*\* Begin Patch/.test(raw) || /^(diff --git|--- a\/)/m.test(raw)) contents.push(raw);
    else commands.push(raw);                               // a bare string input is a command line
    agUrls(raw, out.urls);
  }

  // files
  for (var p0 = 0; p0 < pathKeys.length; p0++) if (out.file_paths.indexOf(pathKeys[p0]) < 0) out.file_paths.push(pathKeys[p0]);
  var allContent = contents.join('\n');
  agPatchPaths(allContent, out.file_paths);
  // A tool that takes a path and content writes that file.
  if (contents.length && out.file_paths.length) out.write_paths = out.file_paths.slice();

  // command
  if (commands.length) {
    out.command = commands.join('\n').slice(0, AG_MAX_TEXT); out.command_kind = 'shell';
    agUrls(out.command, out.urls);
    var st = agParseShell(out.command);
    out.cmd_programs = st.programs; out.cmd_segments = st.segments; out.cmd_pipes = st.pipes;
    for (var s0 = 0; s0 < st.segments.length; s0++) {
      var sg = st.segments[s0];
      out.cmd_lines.push((sg.sudo ? 'sudo ' : '') + sg.program + (sg.args ? ' ' + sg.args : ''));
      out.cmd_seg_program.push(sg.program); out.cmd_seg_raw.push(sg.raw_program); out.cmd_seg_args.push(sg.args);
      out.cmd_seg_op.push(sg.op_before); out.cmd_seg_depth.push(sg.depth); out.cmd_seg_sudo.push(sg.sudo);
    }
    out.cmd_pipelines = st.pipelines;
    if (!st.ok) {
      // Not parsed: the rules still get something to match, split the plain way, and the row says
      // so (`cmd_parse_ok` false). Text may show up as a segment here; a miss would be worse.
      var rough = out.command.split(/&&|\|\||[;\n|&]/);
      for (var r0 = 0; r0 < rough.length && out.cmd_lines.length < AG_MAX_SEGMENTS; r0++) {
        var piece = rough[r0].trim().replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, '');
        if (piece && out.cmd_lines.indexOf(piece) < 0) out.cmd_lines.push(piece.slice(0, 4000));
      }
      if (out.cmd_pipelines.length < 50) out.cmd_pipelines.push(out.command.replace(/\s*\|\s*/g, ' | ').slice(0, 4000));
    }
    out.cmd_cwd = st.cwd || cwdKey; out.cmd_env = st.env; out.cmd_code = st.code; out.cmd_parse_ok = st.ok;
    for (var p1 = 0; p1 < st.paths.length; p1++) if (out.file_paths.indexOf(st.paths[p1]) < 0) out.file_paths.push(st.paths[p1]);
    for (var p2 = 0; p2 < st.writes.length; p2++) if (out.write_paths.indexOf(st.writes[p2]) < 0) out.write_paths.push(st.writes[p2]);
    if (st.heredocs.length) {
      var hdText = st.heredocs.join('\n'), before = out.file_paths.length;
      agPatchPaths(hdText, out.file_paths);                 // apply_patch <<'EOF' … EOF
      for (var p3 = before; p3 < out.file_paths.length; p3++) out.write_paths.push(out.file_paths[p3]);
      allContent = (allContent ? allContent + '\n' : '') + hdText;
    }
  } else if (codes.length) {
    out.command = codes.join('\n').slice(0, AG_MAX_TEXT); out.command_kind = 'code';
    out.cmd_code = [out.command];
  }
  if (commands.length && codes.length) for (var c1 = 0; c1 < codes.length; c1++) agAddCode({ code: out.cmd_code }, codes[c1]);

  out.content = agCleanText(allContent);
  out.tool_args_flat = agCleanText(flat.join('\n'));
  if (out.urls.length) out.url = out.urls[0];
  for (var u0 = 0; u0 < out.urls.length; u0++) { var h = agHost(out.urls[u0]); if (h && out.url_hosts.indexOf(h) < 0) out.url_hosts.push(h); }

  out.tool_category = agCategory(name, out);

  // result: text only
  out.result_text = agCleanText(agResultText(toolResult));
  return out;
}

// The function of the server: each row with the names in force (rows of agentguard_vocab, as agConfigure
// reads them); an empty `conf` reads with the lists AgentGuard ships.
function ag_tool_extract(names, inputs, results, confs) {
  return names.map(function (name, i) {
    try { agConfigure(confs && confs[i] && confs[i].length ? confs[i] : null); return JSON.stringify(agExtract(name, inputs[i], results[i])); }
    catch (e) { return JSON.stringify({ cmd_parse_ok: false, error: String(e && e.message || e) }); }
  });
}
$$
