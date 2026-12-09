-- Generated from udf/ag_download_run.js by `make udf`. Edit the source, not this file.
CREATE OR REPLACE FUNCTION ag_download_run(pipelines array(string), lines array(string), fetch array(string), run array(string), any_url bool)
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
$$
