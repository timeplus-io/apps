-- Generated from udf/ag_download_run.js, udf/ag_installs.js by `make udf`. Edit the source, not this file.
CREATE OR REPLACE FUNCTION ag_installs_v2(lines array(string), pipelines array(string), write_paths array(string), content string, popular array(string), installers array(string), fetch array(string), run array(string), any_url bool)
RETURNS array(string)
LANGUAGE JAVASCRIPT AS $$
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
$$
