-- Generated from udf/ag_installs.js by `make udf`. Edit the source, not this file.
CREATE OR REPLACE FUNCTION ag_installs(lines array(string), pipelines array(string), write_paths array(string), content string, popular array(string))
RETURNS array(string)
LANGUAGE JAVASCRIPT AS $$
// ag_installs: every install a tool call makes, read from its parsed command segments and the
// files it writes (timeplus-io/apps#119). Source of ddl/114_ag_installs.sql (`make udf`).
//
//   ag_installs(lines, pipelines, write_paths, content, popular) -> array of JSON strings, one per
//   installed thing:
//     ecosystem   npm, pypi, cargo, go, gem, brew, apt, composer, docker, mcp, plugin, vscode, script
//     package     name without its version; version when one is given (for a docker image its tag,
//                 or its digest when it has no tag)
//     method      install | ephemeral_exec (npx, uvx, dlx: download and run now) | mcp_add |
//                 plugin_add | extension_add | script (curl … | sh) | lockfile_edit | manifest_install
//     source_kind registry | custom_index | git | url | script_url | local
//     source      the index, repository or URL when it is not the default registry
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
  if (eco === 'pypi') { m = /^([A-Za-z0-9._-]+)(?:\[[^\]]*\])?\s*(?:[=~!<>]=?\s*([^,;\s]+))?/.exec(spec); return m ? [m[1], m[2] || ''] : [spec, '']; }
  m = /^(@[^/@\s]+\/[^@\s]+|[^@\s]+)(?:@(.+))?$/.exec(spec);
  return m ? [m[1], m[2] || ''] : [spec, ''];
}

function agInsSource(spec) {         // where a package spec points when it is not a registry name
  if (/^(git\+|git:\/\/|git@|github:|gitlab:|bitbucket:)/.test(spec) || /^https?:\/\/[^\s]+\.git(#|$)/.test(spec) || /^[\w.-]+\/[\w.-]+#[\w.-]+$/.test(spec)) return 'git';
  if (/^https?:\/\//.test(spec)) return 'url';
  if (/^(\.{0,2}\/|~\/|file:)/.test(spec) || /\.(tgz|tar\.gz|whl|zip)$/.test(spec)) return 'local';
  return '';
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
    var name = sk === 'git' || sk === 'url' || sk === 'local' ? spec : nv[0];
    var o = { ecosystem: e, package: name, version: sk === 'registry' || sk === 'custom_index' ? nv[1] : '', method: m, source_kind: sk,
      source: sk === 'git' || sk === 'url' ? spec : src, global: global, sudo: sudo, yes: yes,
      lookalike: sk === 'registry' || sk === 'custom_index' ? agInsLookalike(e, nv[0], popular) : '', segment: line.slice(0, 500) };
    if (extra) for (var k in extra) o[k] = extra[k];
    if (found.length < 40) found.push(o);
  }
  // python -m pip …, uv pip …, pnpm dlx …, yarn dlx …, pipx run …
  var m = /^(?:python|py) (?:-[a-zA-Z]+ )*-m pip (.*)$/.exec(l); if (m) { prog = 'pip'; rest = m[1]; }
  m = /^uv pip (.*)$/.exec(l); if (m) { prog = 'pip'; rest = m[1]; }
  m = /^uv tool (install|run) (.*)$/.exec(l); if (m) { prog = m[1] === 'run' ? 'uvx' : 'pipx'; rest = m[1] === 'run' ? m[2] : 'install ' + m[2]; }
  m = /^(pnpm|yarn|bun) (dlx|x) (.*)$/.exec(l); if (m) { prog = 'npx'; rest = m[3]; }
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
    yes = !!(w.flags['-y'] || w.flags['--yes']);
    var pk = w.values['-p'] || w.values['--package'] || w.pos[0];
    if (pk) emit('npm', 'ephemeral_exec', pk);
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

function ag_installs(lines, pipelines, writePaths, content, popular) {
  return lines.map(function (x, i) {
    try { return agInstalls(x, pipelines[i], writePaths[i], content[i] || '', popular[i]); } catch (e) { return []; }
  });
}
$$
