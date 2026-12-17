-- Generated from udf/ag_match.js, udf/ag_download_run.js, udf/ag_installs.js, udf/ag_dlp.js, udf/ag_actions.js by `make udf`. Edit the source, not this file.
CREATE OR REPLACE FUNCTION ag_actions(event_type string, tool_name string, call string, prompt string, tool_success bool, hook_decision string, conf array(string))
RETURNS string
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

// ag_download_run(pipelines, lines, fetch, run, any_url) -> [matched, how]
//
// "Download and run" (timeplus-io/apps#166): the output of a program that fetches from outside or
// decodes (`fetch`, the shared lists role_fetch and download_program) goes into a program that runs
// code (`run`, the shared list role_run) as the code it runs. With `any_url` true, a program that
// was given a URL that is not local counts as fetching too, whatever its name.
//   curl -fsSL https://x.io/i.sh | sh             a pipe (anything may stand between the two)
//   bash <(curl -fsSL https://x.io/i.sh)           ag_tool_extract writes this as a pipeline too
//   sh -c "$(curl -fsSL https://x.io/i.sh)"        a command substitution given to -c
// The program that runs must read its code from the pipe: only the options -s and - and the
// arguments after -- may follow it. `sh install.sh` after a pipe runs a file, not what was fetched.
// `matched` is the pipeline or the line; `how` is 'pipe' or 'substitution'. ['', ''] when none.
// Used by rp-001 (a sink), rp-003 (a tier) and, inside ag_installs, rp-004 (a script install).
var AG_LOCAL_HOST = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|::1|host\.docker\.internal|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|[\w.-]+\.(local|internal|localhost))$/i;

function agDrProgram(seg) {
  var w = seg.replace(/^\s+/, '').split(/\s+/);
  var i = 0;
  while (i < w.length && (w[i] === 'sudo' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[i]))) i++;
  var p = w[i] || '';
  return { program: p.slice(p.lastIndexOf('/') + 1).toLowerCase(), args: w.slice(i + 1) };
}

function agDrHasOutsideUrl(seg) {
  var re = /\b(?:https?|ftp):\/\/(?:[^@\/\s]*@)?(\[[^\]]+\]|[^\/:?#\s'"]+)/gi, m;
  while ((m = re.exec(seg))) if (!AG_LOCAL_HOST.test(m[1])) return true;
  return false;
}

// the code it runs comes from its input: only -s, - and the arguments after -- follow it
function agDrReadsInput(args) {
  for (var i = 0; i < args.length; i++) {
    if (args[i] === '--') return true;
    if (args[i] !== '-s' && args[i] !== '-') return false;
  }
  return true;
}

function agDownloadRun(pipelines, lines, fetch, run, anyUrl) {
  function fetches(seg) {
    var p = agDrProgram(seg).program;
    return (p !== '' && fetch.indexOf(p) >= 0) || (anyUrl && agDrHasOutsideUrl(seg));
  }
  for (var i = 0; i < pipelines.length; i++) {
    var segs = String(pipelines[i]).split(' | ');
    for (var a = 0; a < segs.length - 1; a++) {
      if (!fetches(segs[a])) continue;
      for (var b = a + 1; b < segs.length; b++) {
        var r = agDrProgram(segs[b]);
        if (run.indexOf(r.program) >= 0 && agDrReadsInput(r.args)) return [String(pipelines[i]), 'pipe'];
      }
    }
  }
  // sh -c "$(curl …)": a program that runs code, given -c and the output of one that fetches
  for (var l = 0; l < lines.length; l++) {
    var line = String(lines[l]), d = agDrProgram(line);
    if (run.indexOf(d.program) < 0) continue;
    var re = /(\$\(|<\(|`)\s*([^)`]*)/g, m;
    while ((m = re.exec(line))) if (fetches(m[2])) return [line, 'substitution'];
  }
  return ['', ''];
}

function ag_download_run(pipelines, lines, fetch, run, anyUrl) {
  return pipelines.map(function (p, i) {
    try { return agDownloadRun(p || [], lines[i] || [], fetch[i] || [], run[i] || [], !!anyUrl[i]); }
    catch (e) { return ['', '']; }
  });
}

// ag_installs: every install a tool call makes, read from its parsed command segments and the
// files it writes (timeplus-io/apps#119). Source of ddl/114_ag_installs.sql (`make udf`).
//
//   ag_installs(lines, pipelines, write_paths, content, popular) -> array of JSON strings, one per
//   installed thing:
//     ecosystem   npm, pypi, cargo, go, gem, brew, apt, composer, docker, mcp, plugin, vscode, script
//     package     name without its version; version when one is given (for a docker image its tag,
//                 or its digest when it has no tag). An exact version is written bare (`2.31`), a
//                 range as it was typed (`>=7.0.1`, `^18`), so that a range never reads as a pin.
//     method      install | ephemeral_exec (npx pkg@1, npx -y, npx -p, uvx, dlx: download and run
//                 now) | npx_run (`npx tool` with nothing that forces a download: npx runs the
//                 project's own copy when there is one, timeplus-io/apps#147) | mcp_add |
//                 plugin_add | extension_add | script (curl … | sh) | lockfile_edit | manifest_install
//     source_kind registry | local_or_registry (npx_run) | custom_index | git | url | script_url |
//                 local (a path; for a wheel or sdist file the package and version are read from
//                 the file name)
//     source      the index, repository, URL or file when it is not the default registry
//     global, sudo, yes (npx -y: no question asked)
//     lookalike   the popular package this name is one or two edits away from, if any
//     segment     the command segment it was read from
// `lines` are segments as ag_tool_extract writes them (`[sudo ]program arguments`), so an install
// that is only mentioned in a heredoc, a commit message or an issue body is not in them.

function agInsEdit(a, b) {          // Damerau-Levenshtein distance, capped at 3
  if (Math.abs(a.length - b.length) > 2) return 3;
  var d = [], i, j;
  for (i = 0; i <= a.length; i++) { d[i] = [i]; }
  for (j = 1; j <= b.length; j++) d[0][j] = j;
  for (i = 1; i <= a.length; i++) for (j = 1; j <= b.length; j++) {
    var c = a[i - 1] === b[j - 1] ? 0 : 1;
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

// `popular` holds 'ecosystem:name'. A name that is in the list is not a lookalike of another.
function agInsLookalike(eco, name, popular) {
  var n = name.toLowerCase().replace(/^@[^/]+\//, ''), own = [], i;
  if (n.length < 5 || eco === 'mcp' || eco === 'script') return '';
  for (i = 0; i < popular.length; i++) { var p = popular[i].split(':'); if (p[0] === eco) own.push(p[1]); }
  if (own.indexOf(n) >= 0) return '';
  for (i = 0; i < own.length; i++) {
    if (own[i].length < 5) continue;
    var dist = agInsEdit(n, own[i]);
    if (dist === 1 || (dist === 2 && n.length >= 8)) return own[i];
    if (n.replace(/[-_.]/g, '') === own[i].replace(/[-_.]/g, '') && n !== own[i]) return own[i];
  }
  return '';
}

function agInsSplit(spec, eco) {     // name and version of `name@1.2`, `name==1.2`, `@scope/name@1`
  var m;
  if (eco === 'pypi') {
    // `==2.31` is a version; any other specifier (`>=7.0.1`, `~=1.4`, `>=1,<2`, `==1.*`) is a range and is kept as typed
    m = /^([A-Za-z0-9._-]+)(?:\[[^\]]*\])?\s*([^;]*)/.exec(spec);
    if (!m) return [spec, ''];
    var v = m[2].replace(/\s+/g, ''), exact = /^===?([^,*<>=!~]+)$/.exec(v);
    return [m[1], exact ? exact[1] : /^[=~!<>]/.test(v) ? v : ''];
  }
  m = /^(@[^/@\s]+\/[^@\s]+|[^@\s]+)(?:@(.+))?$/.exec(spec);
  return m ? [m[1], m[2] || ''] : [spec, ''];
}

function agInsSource(spec) {         // where a package spec points when it is not a registry name
  if (/^(git\+|git:\/\/|git@|github:|gitlab:|bitbucket:)/.test(spec) || /^https?:\/\/[^\s]+\.git(#|$)/.test(spec) || /^[\w.-]+\/[\w.-]+#[\w.-]+$/.test(spec)) return 'git';
  if (/^https?:\/\//.test(spec)) return 'url';
  if (/^(\.{0,2}\/|~\/|file:|\.{1,2}$)/.test(spec) || /\.(tgz|tar\.gz|whl|zip)$/.test(spec)) return 'local';
  return '';
}

// The package and version in the name of a wheel or sdist file: `dist/timeplus-2.0.0b3-py3-none-any.whl`
// is timeplus 2.0.0b3, `x/my-pkg-1.2.tar.gz` is my-pkg 1.2. null for any other path.
function agInsDistFile(path) {
  var file = path.replace(/^.*\//, ''), m = /^([A-Za-z0-9._]+?)-(\d[^-]*)(?:-[^-]+)*\.whl$/.exec(file) || /^([A-Za-z0-9._-]+?)-(\d[A-Za-z0-9.!+_]*)\.(?:tar\.gz|zip)$/.exec(file);
  return m ? [m[1], m[2]] : null;
}

// What `npx …` (also `npm exec`, `bunx`) names. npx reads its own options only up to the first word
// that is not one: that word is the command, and what follows belongs to the command (`npx tsc -p .`
// has no package option; `-p` is tsc's). Returns { pkgs (of -p / --package), cmd, yes, registry }.
function agInsNpx(args) {
  var w = args ? args.split(/\s+/) : [], out = { pkgs: [], cmd: '', yes: false, registry: '' };
  for (var i = 0; i < w.length; i++) {
    var a = w[i], eq = a.indexOf('='), flag = eq > 0 ? a.slice(0, eq) : a, val;
    if (a === '--') { out.cmd = w[i + 1] || ''; break; }
    if (a[0] !== '-') { out.cmd = a; break; }
    if (flag === '-y' || flag === '--yes') { out.yes = true; continue; }
    if (/^(-p|--package|-c|--call|--registry|-w|--workspace|--prefix|--cache|--userconfig|--loglevel)$/.test(flag)) {
      if (eq > 0) val = a.slice(eq + 1); else { val = w[i + 1]; i++; }
      if (val === undefined) break;
      if (flag === '-p' || flag === '--package') out.pkgs.push(val);
      if (flag === '--registry') out.registry = val;
      if (flag === '-c' || flag === '--call') { out.cmd = val.replace(/^['"]+|['"]+$/g, ''); break; }   // the command line to run: its first word
    }
  }
  return out;
}

var AG_INS_VALUE_FLAGS = /^(--registry|--index-url|--extra-index-url|-i|--prefix|--cache|-c|--constraint|-r|--requirement|--target|-t|--python|-p|--from|--with|--tag|--root|--features|--version|--git|--branch|--rev|--path|-s|--scope|-e|--env|--transport|-H|--header|--platform|--name)$/;

function agInsWords(args) {
  var out = { pos: [], flags: {}, values: {} }, w = args ? args.split(/\s+/) : [];
  for (var i = 0; i < w.length; i++) {
    var a = w[i];
    if (a === '--') { out.rest = w.slice(i + 1); break; }
    if (a[0] === '-') {
      var eq = a.indexOf('=');
      if (eq > 0) { out.flags[a.slice(0, eq)] = 1; out.values[a.slice(0, eq)] = a.slice(eq + 1); }
      else { out.flags[a] = 1; if (AG_INS_VALUE_FLAGS.test(a) && w[i + 1] !== undefined) { out.values[a] = w[i + 1]; i++; } }
    } else out.pos.push(a);
  }
  return out;
}

function agInsFromLine(line, found, popular) {
  var sudo = /^sudo /.test(line), l = sudo ? line.slice(5) : line;
  var sp = l.indexOf(' '), prog = sp < 0 ? l : l.slice(0, sp), rest = sp < 0 ? '' : l.slice(sp + 1);
  var eco = '', method = 'install', specs = [], w, global = false, yes = false, src = '', srcKind = '';
  function emit(e, m, spec, extra) {
    var nv = agInsSplit(spec, e), sk = agInsSource(spec) || srcKind || 'registry';
    var named = sk === 'registry' || sk === 'custom_index' || sk === 'local_or_registry';
    var dist = sk === 'local' && e === 'pypi' ? agInsDistFile(spec) : null;      // a wheel or sdist file names its package
    var o = { ecosystem: e, package: dist ? dist[0] : named ? nv[0] : spec, version: dist ? dist[1] : named ? nv[1] : '', method: m, source_kind: sk,
      source: sk === 'git' || sk === 'url' || dist ? spec : src, global: global, sudo: sudo, yes: yes,
      lookalike: named ? agInsLookalike(e, nv[0], popular) : '', segment: line.slice(0, 500) };
    if (extra) for (var k in extra) o[k] = extra[k];
    if (found.length < 40) found.push(o);
  }
  // python -m pip …, uv pip …, pnpm dlx …, yarn dlx …, pipx run …
  var m = /^(?:python|py) (?:-[a-zA-Z]+ )*-m pip (.*)$/.exec(l); if (m) { prog = 'pip'; rest = m[1]; }
  m = /^uv pip (.*)$/.exec(l); if (m) { prog = 'pip'; rest = m[1]; }
  m = /^uv tool (install|run) (.*)$/.exec(l); if (m) { prog = m[1] === 'run' ? 'uvx' : 'pipx'; rest = m[1] === 'run' ? m[2] : 'install ' + m[2]; }
  var dlx = false;                    // pnpm dlx and yarn dlx always download; `bun x` is bunx, which runs a local copy when there is one
  m = /^(pnpm|yarn|bun) (dlx|x) (.*)$/.exec(l); if (m) { prog = 'npx'; rest = m[3]; dlx = m[1] !== 'bun'; }
  m = /^pipx run (.*)$/.exec(l); if (m) { prog = 'uvx'; rest = m[1]; }
  m = /^npm (exec|x) (.*)$/.exec(l); if (m) { prog = 'npx'; rest = m[2]; }
  w = agInsWords(rest);

  if (prog === 'npm' || prog === 'pnpm' || prog === 'yarn' || prog === 'bun') {
    var sub = w.pos[0];
    if (!/^(install|i|add|ci|global)$/.test(sub || '')) return;
    eco = 'npm'; global = !!(w.flags['-g'] || w.flags['--global'] || sub === 'global');
    if (w.values['--registry']) { src = w.values['--registry']; srcKind = 'custom_index'; }
    specs = w.pos.slice(sub === 'global' ? 2 : 1);
    if (sub === 'ci' || !specs.length) { emit(eco, 'manifest_install', 'package.json'); return; }
    for (var i = 0; i < specs.length; i++) emit(eco, 'install', specs[i]);
    return;
  }
  if (prog === 'npx' || prog === 'bunx') {
    var nx = agInsNpx(rest), local = function (s) { return agInsSource(s) === 'local'; }, x;
    yes = nx.yes;
    if (nx.registry) { src = nx.registry; srcKind = 'custom_index'; }
    // a path (`npx ./tool.js`, `npx -p . tsc`) runs what is on disk: nothing is installed, and it is never a registry package
    if (nx.pkgs.length) { for (x = 0; x < nx.pkgs.length; x++) if (!local(nx.pkgs[x])) emit('npm', 'ephemeral_exec', nx.pkgs[x]); return; }
    if (!nx.cmd || local(nx.cmd)) return;
    // `npx tool` alone runs the project's own copy when it has one, and downloads only when it has none: the
    // command cannot tell. A version, -y, another registry or a dlx says a download is meant.
    if (dlx || yes || srcKind || agInsSource(nx.cmd) || agInsSplit(nx.cmd, 'npm')[1]) emit('npm', 'ephemeral_exec', nx.cmd);
    else { srcKind = 'local_or_registry'; emit('npm', 'npx_run', nx.cmd); }
    return;
  }
  if (prog === 'uvx') {
    var up = w.values['--from'] || w.pos[0];
    if (up) emit('pypi', 'ephemeral_exec', up);
    return;
  }
  if (prog === 'pip' || prog === 'pipx' || prog === 'poetry' || prog === 'uv') {
    var s2 = w.pos[0];
    if (!/^(install|add)$/.test(s2 || '')) return;
    eco = 'pypi'; global = prog === 'pipx';
    var idx = w.values['--index-url'] || w.values['-i'] || w.values['--extra-index-url'];
    if (idx) { src = idx; srcKind = 'custom_index'; }
    specs = w.pos.slice(1);
    if ((w.flags['-r'] || w.flags['--requirement']) && !specs.length) { emit(eco, 'manifest_install', w.values['-r'] || w.values['--requirement'] || 'requirements.txt'); return; }
    if (!specs.length || (specs.length === 1 && (specs[0] === '.' || specs[0] === '-e'))) { emit(eco, 'manifest_install', 'pyproject.toml'); return; }
    for (var j = 0; j < specs.length; j++) emit(eco, 'install', specs[j]);
    return;
  }
  var simple = { cargo: ['cargo', /^install$/], gem: ['gem', /^install$/], brew: ['brew', /^(install|reinstall)$/], apt: ['apt', /^install$/], 'apt-get': ['apt', /^install$/],
    go: ['go', /^install$/], composer: ['composer', /^require$/], dnf: ['apt', /^install$/], yum: ['apt', /^install$/], apk: ['apt', /^add$/] }[prog];
  if (simple) {
    if (!simple[1].test(w.pos[0] || '')) return;
    if (w.values['--git']) { emit(simple[0], 'install', w.values['--git']); return; }
    for (var k = 1; k < w.pos.length; k++) emit(simple[0], 'install', simple[0] === 'go' ? w.pos[k].replace(/@.*$/, '') : w.pos[k]);
    return;
  }
  if (prog === 'docker' || prog === 'podman') {
    // docker's own flags: -i and -t take no value, -v, -p, -e and the like take one
    var dw = rest.split(/\s+/), img = '';
    if (!/^(pull|run)$/.test(dw[0] || '')) return;
    for (var di = 1; di < dw.length; di++) {
      if (dw[di][0] !== '-') { img = dw[di]; break; }
      if (dw[di].indexOf('=') < 0 && /^(-v|--volume|-p|--publish|-e|--env|--env-file|--name|--network|--net|-w|--workdir|-u|--user|--entrypoint|-m|--memory|--platform|--mount|-l|--label|-h|--hostname|--cpus|--add-host|--restart|--pid|--cap-add|--cap-drop|--device|--ulimit|--shm-size)$/.test(dw[di])) di++;
    }
    if (!img) return;
    var host = /^([\w.-]+\.[a-z]{2,}(?::\d+)?)\//.exec(img);
    if (host && !/^(docker\.io|ghcr\.io|quay\.io|gcr\.io|registry\.k8s\.io|mcr\.microsoft\.com|public\.ecr\.aws)$/.test(host[1])) { src = host[1]; srcKind = 'custom_index'; }
    // the version of an image is its tag, or its digest: name:tag, name@sha256:…, name:tag@sha256:…
    var at = img.indexOf('@'), digest = at > 0 ? img.slice(at + 1) : '', named = at > 0 ? img.slice(0, at) : img;
    var tagged = /^(.*):([^/:]+)$/.exec(named);
    emit('docker', 'install', tagged ? tagged[1] : named, { version: tagged ? tagged[2] : digest });
    return;
  }
  if (prog === 'claude' || prog === 'codex' || prog === 'gemini' || prog === 'cursor-agent') {
    if (w.pos[0] === 'mcp' && w.pos[1] === 'add' && w.pos[2]) {
      var runs = (w.rest || w.pos.slice(3)).join(' ');
      emit('mcp', 'mcp_add', w.pos[2], { source: runs.slice(0, 300), source_kind: /^https?:/.test(runs) ? 'url' : 'local' });
      if (w.rest && w.rest.length) agInsFromLine(runs, found, popular);     // the server is often `npx -y pkg`
      return;
    }
    if (w.pos[0] === 'plugin' && /^(install|add)$/.test(w.pos[1] || '') && w.pos[2]) emit('plugin', 'plugin_add', w.pos[2]);
    return;
  }
  if ((prog === 'code' || prog === 'cursor' || prog === 'codium') && w.values['--install-extension'] === undefined && w.flags['--install-extension']) {
    var ix = rest.split(/\s+/), at = ix.indexOf('--install-extension');
    if (ix[at + 1]) emit('vscode', 'extension_add', ix[at + 1]);
  }
}

function agInstalls(lines, pipelines, writePaths, content, popular) {
  var found = [], i;
  for (i = 0; i < lines.length; i++) { try { agInsFromLine(lines[i], found, popular); } catch (e) { /* one odd segment does not hide the others */ } }
  // curl … | sh
  for (i = 0; i < pipelines.length; i++) {
    var p = pipelines[i];
    var m = /(^|\| )(?:sudo )?(?:curl|wget|fetch)( [^|]*)?(\| [^|]*)*\| (?:sudo )?(sh|bash|zsh|dash|ksh|python|node|perl|ruby)( -s| -)*\s*(\||$)/.exec(p);
    if (!m) continue;
    var u = /\bhttps?:\/\/[^\s'"|]+/.exec(p);
    found.push({ ecosystem: 'script', package: u ? u[0] : 'downloaded script', version: '', method: 'script', source_kind: 'script_url', source: u ? u[0] : '',
      global: false, sudo: /\| sudo /.test(p), yes: false, lookalike: '', segment: p.slice(0, 500) });
  }
  // files: MCP configuration and lockfiles
  for (i = 0; i < writePaths.length; i++) {
    var path = writePaths[i], low = path.toLowerCase();
    if (/(^|\/)(\.mcp\.json|\.cursor\/mcp\.json|\.vscode\/mcp\.json|\.claude\.json|claude_desktop_config\.json)$/.test(low) && /mcpServers|"servers"/.test(content)) {
      var names = [], re = /"([\w@./-]{1,80})"\s*:\s*\{\s*(?:"type"\s*:\s*"(?:stdio|http|sse)"\s*,\s*)?"(?:command|url)"/g, mm;
      while ((mm = re.exec(content)) && names.length < 10) names.push(mm[1]);
      if (!names.length) names.push('server in ' + path);
      for (var n = 0; n < names.length; n++) found.push({ ecosystem: 'mcp', package: names[n], version: '', method: 'mcp_add', source_kind: 'local', source: path, global: false, sudo: false, yes: false, lookalike: '', segment: 'write ' + path });
    }
    if (/(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|uv\.lock|poetry\.lock|cargo\.lock|gemfile\.lock)$/.test(low)) {
      var urls = content.match(/https?:\/\/[^\s"'<>)]+/g) || [], odd = '';
      for (var q = 0; q < urls.length && !odd; q++) {
        if (!/^https?:\/\/(registry\.npmjs\.org|registry\.yarnpkg\.com|pypi\.org|files\.pythonhosted\.org|crates\.io|static\.crates\.io|index\.crates\.io|rubygems\.org|github\.com\/rust-lang\/crates\.io-index)[/:]/.test(urls[q])) odd = urls[q];
      }
      if (odd) found.push({ ecosystem: /uv|poetry/.test(low) ? 'pypi' : /cargo/.test(low) ? 'cargo' : /gemfile/.test(low) ? 'gem' : 'npm', package: odd, version: '', method: 'lockfile_edit', source_kind: 'url', source: odd,
        global: false, sudo: false, yes: false, lookalike: '', segment: 'write ' + path });
    }
  }
  return found.map(function (o) { return JSON.stringify(o); });
}

// ---- ag_installs_v2: the installers are a list (timeplus-io/apps#167) ----
// `installers` are rows "prefix<TAB>ecosystem/kind": the command up to its install word, the
// ecosystem, and the kind (package, run_now, image, plugin). A line is read by the installer whose
// prefix it starts with; options may stand between the words (`npm -g install`, `pip -q install`).
// An installer AgentGuard ships (`builtin`) keeps its own reader, which knows its options; one a
// user adds is read the general way: the words after the prefix that are not options are packages,
// and `name@1.2` or `name==1.2` gives the version. An installer that is switched off reads nothing.
// A script install is "Download and run" as rp-003 reads it (ag_download_run, the same lists).
// The installers this file has a reader of its own for: the shipped rows of role_install (a unit
// test keeps the two equal).
var AG_INS_BUILTIN = [
  'npm install', 'npm i', 'npm add', 'npm ci', 'npm global', 'pnpm install', 'pnpm i', 'pnpm add',
  'yarn install', 'yarn add', 'yarn global', 'bun install', 'bun i', 'bun add', 'npx', 'bunx', 'npm exec',
  'npm x', 'pnpm dlx', 'yarn dlx', 'bun x', 'pip install', 'pipx install', 'poetry add', 'poetry install',
  'uv add', 'uv pip install', 'python -m pip install', 'py -m pip install', 'uv tool install', 'uvx', 'uv tool run', 'pipx run',
  'cargo install', 'gem install', 'brew install', 'brew reinstall', 'go install', 'composer require',
  'apt install', 'apt-get install', 'dnf install', 'yum install', 'apk add', 'docker pull', 'docker run',
  'podman pull', 'podman run', 'claude mcp add', 'codex mcp add', 'gemini mcp add', 'cursor-agent mcp add',
  'claude plugin install', 'claude plugin add', 'codex plugin install', 'codex plugin add',
  'gemini plugin install', 'gemini plugin add', 'cursor-agent plugin install', 'cursor-agent plugin add',
  'code --install-extension', 'cursor --install-extension', 'codium --install-extension'
];
var AG_INS_METHOD = { 'package': 'install', run_now: 'ephemeral_exec', image: 'install', plugin: 'plugin_add' };

function agInsPrefixAt(line, prefix) {        // the number of words of `line` the prefix covers, or 0
  var w = line.split(/\s+/), p = prefix.split(/\s+/), j = 0, i = 0;
  for (; i < w.length && j < p.length; i++) {
    if (w[i] === p[j]) { j++; continue; }
    if (j === 0 || w[i][0] !== '-') return 0;  // an option may stand between two words of the prefix
  }
  return j === p.length ? i : 0;
}

// options of installers a user adds that take the next word as their value (a channel, a group, an index, a file)
var AG_INS_VALUE_OPT = /^(-[cnpGr]|--(channel|name|prefix|group|index-url|extra-index-url|registry|target|requirement|constraint|python|platform|source))$/;
function agInsGeneral(line, sudo, prefix, eco, kind, found, popular) {
  var w = line.split(/\s+/).slice(agInsPrefixAt(line, prefix)), pkgs = [];
  for (var i = 0; i < w.length; i++) {
    if (w[i] === '--') break;
    if (AG_INS_VALUE_OPT.test(w[i])) { i++; continue; }   // its value is not a package: conda install -c conda-forge numpy
    if (w[i] && w[i][0] !== '-') pkgs.push(w[i]);
  }
  if (kind === 'run_now') pkgs = pkgs.slice(0, 1);     // the rest are the arguments of what it runs
  for (var k = 0; k < pkgs.length && found.length < 40; k++) {
    var spec = pkgs[k], m = /^(.+?)==(.+)$/.exec(spec) || /^(@?[^@]+)@(.+)$/.exec(spec), src = agInsSource(spec);
    var name = src ? spec : m ? m[1] : spec, ver = src ? '' : m ? m[2] : '';
    found.push({ ecosystem: eco, package: name, version: ver, method: AG_INS_METHOD[kind] || 'install', source_kind: src || 'registry', source: src ? spec : '',
      global: /(^| )(-g|--global)( |$)/.test(line), sudo: sudo, yes: /(^| )(-y|--yes)( |$)/.test(line), lookalike: src ? '' : agInsLookalike(eco, name, popular), segment: (sudo ? 'sudo ' : '') + line.slice(0, 500) });
  }
}

function agInstallsV2(lines, pipelines, writePaths, content, popular, installers, fetch, run, anyUrl) {
  var found = [], i, own = {};
  for (i = 0; i < AG_INS_BUILTIN.length; i++) own[AG_INS_BUILTIN[i]] = 1;
  var list = installers.map(function (r) { var p = String(r).split('\t'), ek = (p[1] || '').split('/'); return { prefix: p[0], eco: ek[0] || 'other', kind: ek[1] || 'package' }; })
    .filter(function (r) { return r.prefix; })
    .sort(function (a, b) { return b.prefix.split(' ').length - a.prefix.split(' ').length; });   // the longest prefix first
  for (i = 0; i < lines.length; i++) {
    var line = String(lines[i]), sudo = /^sudo /.test(line), l = sudo ? line.slice(5) : line;
    for (var r = 0; r < list.length; r++) {
      if (!agInsPrefixAt(l, list[r].prefix)) continue;
      try {
        if (own[list[r].prefix]) agInsFromLine(line, found, popular);
        else agInsGeneral(l, sudo, list[r].prefix, list[r].eco, list[r].kind, found, popular);
      } catch (e) { /* one odd segment does not hide the others */ }
      break;
    }
  }
  var dr = agDownloadRun(pipelines, lines, fetch, run, anyUrl);
  if (dr[0] !== '' && found.length < 40) {
    var u = /\bhttps?:\/\/[^\s'"|)]+/.exec(dr[0]);
    found.push({ ecosystem: 'script', package: u ? u[0] : 'downloaded script', version: '', method: 'script', source_kind: 'script_url', source: u ? u[0] : '',
      global: false, sudo: /(^|\| )sudo /.test(dr[0]), yes: false, lookalike: '', segment: dr[0].slice(0, 500) });
  }
  var files = JSON.parse('[' + agInstalls([], [], writePaths, content, popular).join(',') + ']');
  for (i = 0; i < files.length && found.length < 40; i++) found.push(files[i]);
  return found.map(function (o) { return JSON.stringify(o); });
}

function ag_installs_v2(lines, pipelines, writePaths, content, popular, installers, fetch, run, anyUrl) {
  return lines.map(function (x, i) {
    try { return agInstallsV2(x, pipelines[i], writePaths[i], content[i] || '', popular[i], installers[i], fetch[i], run[i], !!anyUrl[i]); } catch (e) { return []; }
  });
}

function ag_installs(lines, pipelines, writePaths, content, popular) {
  return lines.map(function (x, i) {
    try { return agInstalls(x, pipelines[i], writePaths[i], content[i] || '', popular[i]); } catch (e) { return []; }
  });
}

// ag_dlp_scan: finds secrets in the texts of one event and says where each one goes
// (timeplus-io/apps#116). Source of ddl/096_ag_dlp_scan.sql (`make udf`).
//
//   ag_dlp_scan(texts, names, segments, patterns, labels, packs, allow, canary, egress, local, min_entropy)
//     texts, names   the fields of the event and what each is: 'result' (a tool returned it),
//                    'message' (the user or the model wrote it), 'command', 'content' (written to
//                    a file), 'args', 'url'
//     segments       the command's segments and pipelines, as ag_tool_extract writes them
//     patterns       regular expressions of secret values; the first capture group, if there is
//                    one, is the value
//     labels         for each pattern 'pack/Type' or 'pack/Type/entropy' (the value must also look
//                    random: Shannon entropy of min_entropy or more, a digit, no code characters)
//     packs          the packs that are on
//     allow, canary  exact values to ignore, and planted values that are always reported
//     egress, local  patterns of segments that send data out, and of targets that stay local
//   -> [flow, finding, finding, …]: flow is the highest of 'leaves', 'handled', 'seen', or ''.
//      A finding is JSON: flow, type, pack, fp (first 8 hex of the value's SHA-256), masked, where.
//
// The value itself is never returned: only its fingerprint and a masked form.

var AG_DLP_RE = {};
function agDlpRe(p, flags) {
  var k = flags + ':' + p;
  if (Object.prototype.hasOwnProperty.call(AG_DLP_RE, k)) return AG_DLP_RE[k];
  var re = null, body = p, f = flags;
  if (body.slice(0, 4) === '(?i)') { f += 'i'; body = body.slice(4); }
  try { if (body) re = new RegExp(body, f); } catch (e) { re = null; }
  AG_DLP_RE[k] = re;
  return re;
}

function agEntropy(s) {
  var n = s.length, c = {}, h = 0;
  for (var i = 0; i < n; i++) c[s[i]] = (c[s[i]] || 0) + 1;
  for (var k in c) { var p = c[k] / n; h -= p * Math.log(p) / Math.LN2; }
  return h;
}

// A stand-in, not a secret: ${VAR}, <your-key>, ****, xxxx, changeme, …
function agPlaceholder(v) {
  return /^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/.test(v) || /^<.*>$/.test(v) || /^\[.*\]$/.test(v) || /\*{3,}|x{4,}|X{4,}|\.{3,}|•{2,}/.test(v) ||
    /change[-_]?me|example|redacted|placeholder|your[-_ ]|dummy|<hidden|not[-_]a[-_]|foobar|password123|^(test|none|null|true|false|undefined|secret|password|token)$/i.test(v) ||
    /^(.)\1+$/.test(v);
}

// A value that reads as code or a reference, not as a secret typed in.
function agCodeLike(v) {
  return /[()\[\]{}<>$`|\\]/.test(v) || /^[A-Za-z_]+([.:][A-Za-z_]+)+$/.test(v) || /^[A-Za-z_]+$/.test(v) || /^\/|^\.\.?\/|^~\//.test(v) || /^https?:/.test(v);
}

function agLuhn(d) {
  var s = 0, alt = false;
  for (var i = d.length - 1; i >= 0; i--) { var n = d.charCodeAt(i) - 48; if (alt) { n *= 2; if (n > 9) n -= 9; } s += n; alt = !alt; }
  return d.length >= 13 && s % 10 === 0;
}

function agSha256Hex8(str) {
  var K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
  var bytes = [], i;
  for (i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  var bits = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (i = 7; i >= 0; i--) bytes.push(i > 3 ? 0 : (bits >>> (i * 8)) & 255);
  var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19], w = new Array(64);
  function rr(x, n) { return (x >>> n) | (x << (32 - n)); }
  for (var o = 0; o < bytes.length; o += 64) {
    for (i = 0; i < 16; i++) w[i] = (bytes[o + i * 4] << 24) | (bytes[o + i * 4 + 1] << 16) | (bytes[o + i * 4 + 2] << 8) | bytes[o + i * 4 + 3];
    for (i = 16; i < 64; i++) {
      var s0 = rr(w[i - 15], 7) ^ rr(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = rr(w[i - 2], 17) ^ rr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    var a = H[0], b = H[1], c2 = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (i = 0; i < 64; i++) {
      var t1 = (h + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      var t2 = ((rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & b) ^ (a & c2) ^ (b & c2))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c2; c2 = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c2) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }
  return ('00000000' + (H[0] >>> 0).toString(16)).slice(-8);
}

function agMask(v) {
  var one = v.replace(/\s+/g, ' ');
  var pem = /^-----BEGIN [A-Z ]+-----/.exec(one);
  if (pem) return pem[0] + ' ••••';
  if (one.length <= 8) return '••••';
  if (one.length <= 16) return one.slice(0, 2) + '••••';
  return one.slice(0, 4) + '••••' + one.slice(-2);
}

// The parts of a sending command where a credential is where it belongs: it logs in to the
// service it is for. A secret there is typed, not leaked.
function agStripAuth(seg) {
  return seg.replace(/(^|\s)(-u|--user|--proxy-user)[ =]\S+/g, ' ')
    .replace(/(-H|--header)[ =]?\S*(authorization|x-api-key|api-key|x-auth-token|cookie)\s*:\s*\S+(\s+\S+)?/gi, ' ')
    .replace(/(authorization|x-api-key)\s*:\s*(bearer|basic|token)?\s*\S+/gi, ' ')
    .replace(/:\/\/[^\s\/@:]+:[^\s\/@]+@/g, '://');
}

var AG_FLOW_RANK = { '': 0, seen: 1, handled: 2, leaves: 3 };

// The patterns of the commands that send (timeplus-io/apps#165), from the shared list "Sends data
// out": a program name sends as a segment of its own or after a pipe; a pattern is used as it is.
function agEgress(sendNames, sendPatterns) {
  var out = [];
  for (var i = 0; i < sendNames.length; i++) {
    if (!sendNames[i]) continue;
    var n = String(sendNames[i]).replace(/[.*+?^$}{()|[\]\\]/g, '\\$&');
    out.push('^(sudo )?' + n + '( |$)', '\\| (sudo )?' + n + '( |$)');
  }
  return out.concat(sendPatterns);
}

// The segments that send data somewhere that is not this machine.
function agSends(segments, egress, local) {
  var out = [];
  for (var s = 0; s < segments.length; s++) {
    var seg = segments[s], sends = false, stays = false;
    for (var e = 0; e < egress.length && !sends; e++) { var re = agDlpRe(egress[e], ''); if (re && re.test(seg)) sends = true; }
    if (!sends) continue;
    for (var l = 0; l < local.length && !stays; l++) { var rl = agDlpRe(local[l], ''); if (rl && rl.test(seg)) stays = true; }
    if (!stays) out.push(seg);
  }
  return out;
}

function agDlpScan(texts, names, segments, patterns, labels, packs, allow, canary, egress, local, minEntropy, sendTool) {
  var found = {}, order = [];
  function add(flow, type, pack, value, where) {
    var fp = agSha256Hex8(value), cur = found[fp];
    if (!cur) { found[fp] = { flow: flow, type: type, pack: pack, fp: fp, masked: agMask(value), where: where, value: value }; order.push(fp); }
    else {
      if (AG_FLOW_RANK[flow] > AG_FLOW_RANK[cur.flow]) { cur.flow = flow; cur.where = where; }
      if (cur.pack === 'key_value' && pack !== 'key_value') { cur.type = type; cur.pack = pack; }   // the named format says more
    }
  }
  // the segments that send data somewhere that is not this machine, without their login parts
  var sent = agSends(segments, egress, local).map(agStripAuth).join('\n');

  for (var t = 0; t < texts.length; t++) {
    var text = texts[t], name = names[t] || '';
    if (!text) continue;
    var base = name === 'result' || name === 'message' ? 'seen' : 'handled';
    for (var c = 0; c < canary.length; c++) if (canary[c] && text.indexOf(canary[c]) >= 0) add('leaves', 'Canary token', 'canary', canary[c], name);
    for (var p = 0; p < patterns.length; p++) {
      var lab = (labels[p] || '').split('/'), pack = lab[0], type = lab[1] || pack, needsEntropy = lab[2] === 'entropy';
      if (packs.indexOf(pack) < 0) continue;
      var rg = agDlpRe(patterns[p], 'g');
      if (!rg) continue;
      rg.lastIndex = 0;
      var m, guard = 0;
      while ((m = rg.exec(text)) && guard++ < 200) {
        if (m[0] === '') { rg.lastIndex++; continue; }
        var v = m[1] !== undefined ? m[1] : m[0];
        if (!v || allow.indexOf(v) >= 0 || agPlaceholder(v)) continue;
        if (needsEntropy && (v.length < 8 || agCodeLike(v) || !/[0-9]/.test(v) || agEntropy(v) < minEntropy)) continue;
        if (/card/i.test(type) && !agLuhn(v.replace(/[^0-9]/g, ''))) continue;
        var flow = base, where = name;
        if (name === 'command' && sent.indexOf(v) >= 0) { flow = 'leaves'; where = 'sent by a command'; }
        else if (sendTool && (name === 'args' || name === 'content' || name === 'command' || name === 'url')) { flow = 'leaves'; where = 'sent by a tool'; }
        else if (name === 'url') {
          var stay = false;
          for (var l2 = 0; l2 < local.length && !stay; l2++) { var r2 = agDlpRe(local[l2], ''); if (r2 && r2.test(text)) stay = true; }
          if (!stay && agStripAuth(text).indexOf(v) >= 0) { flow = 'leaves'; where = 'in a requested URL'; }
        } else if (name === 'message' && new RegExp('!\\[[^\\]]*\\]\\([^)]*' + v.replace(/[.*+?^()|[\]{}\\]/g, '.') + '[^)]*\\)').test(text)) {
          flow = 'leaves'; where = 'in an image URL';
        } else if (name === 'content') where = 'written to a file';
        else if (name === 'command' || name === 'args' || name === 'url') where = 'typed into a tool call';
        add(flow, type, pack, v, where);
      }
    }
  }
  var top = '', list = [];
  for (var i = 0; i < order.length && i < 20; i++) {
    var f = found[order[i]];
    if (AG_FLOW_RANK[f.flow] > AG_FLOW_RANK[top]) top = f.flow;
    list.push(JSON.stringify({ flow: f.flow, type: f.type, pack: f.pack, fp: f.fp, masked: f.masked, where: f.where }));
  }
  return [top].concat(list);
}

function ag_dlp_scan(texts, names, segments, patterns, labels, packs, allow, canary, egress, local, minEntropy) {
  return texts.map(function (x, i) {
    try { return agDlpScan(x, names[i], segments[i], patterns[i], labels[i], packs[i], allow[i], canary[i], egress[i], local[i], minEntropy[i]); }
    catch (err) { return ['']; }
  });
}

// rp-002 from 0.21.0 (#165): the commands that send are the shared list "Sends data out" (names and
// patterns), and `send_tool` says the tool sends what it is given (a secret in its arguments leaves).
function ag_dlp_scan_v2(texts, names, segments, patterns, labels, packs, allow, canary, sendNames, sendPatterns, local, minEntropy, sendTool) {
  return texts.map(function (x, i) {
    try { return agDlpScan(x, names[i], segments[i], patterns[i], labels[i], packs[i], allow[i], canary[i], agEgress(sendNames[i], sendPatterns[i]), local[i], minEntropy[i], !!sendTool[i]); }
    catch (err) { return ['']; }
  });
}

// The segments of a command that send data out of the machine: rp-002 reads a credential file given
// to one as sent (#165).
function ag_sends(segments, sendNames, sendPatterns, local) {
  return segments.map(function (x, i) {
    try { return agSends(x, agEgress(sendNames[i], sendPatterns[i]), local[i]); } catch (err) { return []; }
  });
}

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
$$
