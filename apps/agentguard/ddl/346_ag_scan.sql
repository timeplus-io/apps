-- Generated from udf/ag_installs.js, udf/ag_dlp.js, udf/ag_scan.js by `make udf`. Edit the source, not this file.
CREATE OR REPLACE FUNCTION ag_scan(event_type string, call string, message string, lists string)
RETURNS string
LANGUAGE JAVASCRIPT AS $$
// agInstalls: every install a tool call makes, read from its parsed command segments and the
// files it writes (timeplus-io/apps#119). Part of ag_fit and ag_scan: `make udf` bundles it into
// ddl/345_ag_fit.sql and ddl/346_ag_scan.sql.
//
//   agInstalls(lines, pipelines, write_paths, content, popular) -> array of JSON strings, one per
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

// ---- the installers are a list (timeplus-io/apps#167); ag_scan reads them ----
// The installers are rows of agentguard_vocab (kind install, op starts): the command up to its install
// word, the ecosystem, and the kind (package, run_now, image, plugin). A line is read by the installer whose
// prefix it starts with; options may stand between the words (`npm -g install`, `pip -q install`).
// An installer AgentGuard ships (`builtin`) keeps its own reader, which knows its options; one a
// user adds is read the general way (agInsGeneral): the words after the prefix that are not options are packages,
// and `name@1.2` or `name==1.2` gives the version. An installer that is switched off reads nothing.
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

// The number of words of `line` the prefix covers, or 0. An option may stand between two words of the prefix, and the word
// after it is taken as its value: `kubectl -n payments delete`, `git -C /repo push`, `aws --profile prod ec2 …`. Which
// options take a value is not known here, so `npm --silent run publish` reads as `npm publish` (timeplus-io/apps#224).
function agInsPrefixAt(line, prefix) {
  var w = line.split(/\s+/), p = prefix.split(/\s+/), j = 0, i = 0;
  for (; i < w.length && j < p.length; i++) {
    if (w[i] === p[j]) { j++; continue; }
    if (j === 0) return 0;
    if (w[i][0] === '-') continue;                                      // an option
    if (w[i - 1][0] === '-' && w[i - 1].indexOf('=') < 0) continue;     // its value
    return 0;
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

// agDlpScan: finds secrets in the texts of one event and says where each one goes
// (timeplus-io/apps#116). Part of ag_scan: `make udf` bundles it into
// ddl/346_ag_scan.sql.
//
//   agDlpScan(texts, names, segments, patterns, labels, packs, allow, canary, egress, local, min_entropy)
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
$$
