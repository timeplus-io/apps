// The test box of a part of Settings (timeplus-io/apps#163): paste a command, a tool call or a text,
// and the page shows which kind of the step recognises it, by which value of which list. It uses the
// lists as they are on the page, saved or not.
//
// A call is read by the very function the rule reads it with (ag_tool_extract_v2, given the argument
// names and roles on the page), in a plain query: no stream is written. Download and run and the
// installs come from their functions too. The rest is matched here, value by value, as the rule
// matches it: a pattern on each program of the command, a name on the program or the tool, a path on
// the files. It says what recognises the call, not the finding the rule would write.
import { q } from './queries.js';
import { LISTS, fieldsOf } from './parts.js';

const arr = list => `[${list.map(q).join(', ')}]`;
const on = (s, key, only = '') => s.items(key, only).filter(r => r.enabled !== false);

/** A pasted test: `Tool {json}` is a tool call; anything else a shell command. */
export function parseCall(text) {
  // Tool {…}, or Tool [{…}] as a transcript writes a call (its input in a list of one)
  const t = String(text || '').trim(), m = /^([A-Za-z_][\w.:-]*)\s*(\{[\s\S]*\}|\[\s*\{[\s\S]*\}\s*\])$/.exec(t);
  if (m) {
    try {
      let v = JSON.parse(m[2]);
      if (Array.isArray(v)) v = v.length === 1 ? v[0] : null;
      if (v && typeof v === 'object' && !Array.isArray(v)) return { tool: m[1], input: m[2][0] === '{' ? m[2] : JSON.stringify(v), args: Object.keys(v) };
    } catch { /* a command after all */ }
  }
  return { tool: 'Bash', input: JSON.stringify({ command: t }), args: ['command'] };
}
/** The configuration the extraction reads: every shared value in force, as "key\tvalue\ttext". */
// as the view sends them: a list whose values were all deleted is one empty row, so that it reads as empty, not as the defaults
export const confOf = s => [...new Set(fieldsOfShared().map(f => f.key))].flatMap(k => { const rows = on(s, k); return rows.length ? rows.map(r => `${k}\t${r.value}\t${r.value_text || ''}`) : s.items(k).length ? [`${k}\t\t`] : []; });
const fieldsOfShared = () => Object.keys(LISTS).filter(k => LISTS[k].shared).map(key => ({ key }));

/** One query: the call as the rule reads it, and what download and run and the installers make of it. */
export function testSQL(call, s) {
  const fetch = [...on(s, 'role_fetch'), ...on(s, 'download_program')].map(r => r.value), run = on(s, 'role_run').map(r => r.value), any = s.num('download_any_url') > 0 ? 'true' : 'false';
  const installers = on(s, 'role_install').map(r => `${r.value}\t${r.value_text || ''}`), popular = on(s, 'popular_package').map(r => r.value);
  return `SELECT x, ag_download_run(json_extract(x, 'cmd_pipelines', 'array(string)'), json_extract(x, 'cmd_lines', 'array(string)'), ${arr(fetch)}, ${arr(run)}, ${any}) AS d,
  ag_installs_v2(json_extract(x, 'cmd_lines', 'array(string)'), json_extract(x, 'cmd_pipelines', 'array(string)'), json_extract(x, 'write_paths', 'array(string)'), json_extract_string(x, 'content'), ${arr(popular)}, ${arr(installers)}, ${arr(fetch)}, ${arr(run)}, ${any}) AS i
FROM (SELECT ag_tool_extract_v2(${q(call.tool)}, ${q(call.input)}, '', ${arr(confOf(s))}) AS x)`;
}

// ---- matching one value, by the form it is written in ----
const re = p => { const i = p.startsWith('(?i)'); try { return new RegExp(i ? p.slice(4) : p, i ? 'i' : ''); } catch { return null; } };
// A path as the rules compare it, and a path pattern as they read it: the same code as udf/ag_match.js
// (agNormPath, agGlob), so that the test box and the rule agree. `~/.ssh/*` and `/etc/*` match from the
// start; `.env*` the file name; `*` stays in one part, `**` crosses them; a trailing `/` covers what is under it.
export const normPath = p => String(p).replace(/^(\$\{?HOME\}?|\/Users\/[^/]+|\/home\/[^/]+|\/root)(?=\/|$)/, '~').replace(/\/{2,}/g, '/');
export function globRe(g) {
  const s = normPath(String(g).trim());
  let body = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '*') { if (s[i + 1] === '*') { body += '.*'; i++; } else body += '[^/]*'; }
    else if (c === '?') body += '[^/]';
    else body += c.replace(/[.+^()|[\]{}\\]/, '\\' + c).replace('$', '\\x24');
  }
  if (s.endsWith('/')) body += '.*';
  try { return new RegExp((s[0] === '/' || s[0] === '~' ? '^' : '(^|/)') + body + '/?$', 'i'); } catch { return /(?!)/; }
}
const hostOf = u => { const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]*@)?([^/:?#\s]+)/i.exec(String(u || '')); return m ? m[1].toLowerCase() : ''; };

/** What each list is matched on (the parts of a read call). */
export function candidates(key, x, call, text) {
  const seg = (x.cmd_segments || []).map(g => (g.sudo ? 'sudo ' : '') + g.program + (g.args ? ' ' + g.args : ''));
  const tool = String(call.tool || ''), files = [...(x.file_paths || []), ...(x.write_paths || [])], words = [x.content, x.result_text, x.command, text].filter(Boolean).join('\n');
  const L = LISTS[key] || {};
  if (/^arg_/.test(key)) return call.args || [];
  if (['role_fetch', 'download_program', 'role_run', 'ordinary_program'].includes(key)) return x.cmd_seg_program || [];
  if (key === 'role_send') return [...seg, ...(x.cmd_seg_program || [])];
  if (key === 'role_install') return x.cmd_lines || [];
  if (['role_internal', 'outside_tool', 'outside_issue_word'].includes(key)) return [tool.toLowerCase()];
  if (['public_post_tool', 'send_tool', 'outside_no_content_tool', 'role_mcp_form'].includes(key)) return [tool];
  if (['trusted_source', 'common_host', 'trusted_registry'].includes(key)) return [...(x.urls || []), ...(x.url_hosts || [])];
  if (key === 'local_target') return [...seg, ...(x.urls || [])];
  if (key === 'hijack_env') return (x.cmd_env || []).map(e => String(e).split('=')[0]);
  if (['secret_pattern', 'allow_value', 'canary_value', 'instruction_marker_pattern'].includes(key)) return [words];
  if ((L.forms || [])[0] === 'path') return files;
  return seg;
}
/** Whether one value of a list matches one candidate. */
export function matches(key, row, cand) {
  const form = row.form || (LISTS[key] || { forms: ['pattern'] }).forms[0], v = String(row.value), c = String(cand);
  if (form === 'pattern') { const r = re(v); return !!(r && r.test(c)); }
  if (form === 'path') return globRe(v).test(normPath(c));
  if (key === 'role_install') return c === v || c.startsWith(v + ' ');
  if (['outside_tool', 'outside_issue_word'].includes(key)) return c.includes(v.toLowerCase());
  if (['trusted_source', 'common_host', 'trusted_registry'].includes(key)) { const h = hostOf(c) || c.toLowerCase(), w = v.toLowerCase(); return h === w || h.endsWith('.' + w) || c.includes(w); }
  if (['secret_pattern', 'allow_value', 'canary_value', 'instruction_marker_pattern'].includes(key)) return c.includes(v);
  if (key === 'role_send') return c === v || c.startsWith(v + ' ') || c.startsWith('sudo ' + v + ' ');
  return c === v;
}

/**
 * What recognises a test, part by part: one entry per kind of the part that matched, or per list
 * when the part has no kinds. { label, on, hits: [{ list, value, cand }], except } — an `except`
 * entry is an exception that matched, which takes the call out.
 */
export function explain(part, s, x, call, text = '', more = {}) {
  const out = [];
  for (const f of part.fields) {
    const lists = f.kind === 'list' ? [f] : f.lists || [];
    const hits = [];
    for (const l of lists) {
      if (l.kind !== 'list') continue;
      const cands = candidates(l.key, x, call, text);
      for (const r of on(s, l.key, l.only)) { const cand = cands.find(c => matches(l.key, r, c)); if (cand !== undefined) hits.push({ list: LISTS[l.key].label, key: l.key, value: r.value, cand }); }
    }
    // Download and run is a process over two lists, read by its function
    if (more.download && more.download[0] && lists.some(l => l.key === 'role_run')) hits.push({ list: 'Download and run', key: 'download_run', value: more.download[1] === 'pipe' ? 'piped into a program that runs code' : 'run from a substitution', cand: more.download[0] });
    if (!hits.length) continue;
    const kindOn = f.kind === 'check' ? !!(s.get(f.key, f.item) && s.get(f.key, f.item).enabled !== false) : f.kind === 'onoff' ? s.text(f.key, f.item) !== 'off' : f.kind === 'toggle' ? s.num(f.key) > 0 : true;
    out.push({ label: f.label || LISTS[f.key].label, on: kindOn, hits, except: f.kind === 'except' || !!(f.kind === 'list' && LISTS[f.key].except) });
  }
  return out;
}

/** What the read call holds, in a few words, for the head of the result. */
export function readOf(x) {
  const out = [];
  // the programs by step: a pipe joins them, a new step starts after ; && || or a new line
  const steps = [];
  for (const g of x.cmd_segments || []) if (g.depth > 0 || (g.op_before === '|' && steps.length)) steps[steps.length - 1].push(g.depth > 0 ? `(${g.program})` : g.program); else steps.push([g.program]);
  if (steps.length) out.push(['Steps', steps.map((st, i) => `${i + 1} ${st.join(' | ').replace(/ \| \(/g, ' (')}`).join(' · ')]);
  if (x.url) out.push(['URL', x.url]);
  const files = [...new Set([...(x.file_paths || []), ...(x.write_paths || [])])];
  if (files.length) out.push(['Files', files.join(', ')]);
  if (x.content) out.push(['Content', String(x.content).slice(0, 120)]);
  return out;
}

// ---- the whole call, on Shared settings (#174): its steps, the role of each program, Download and run, and each rule ----
const ROLE_LISTS = [['role_fetch', 'Fetch'], ['download_program', 'Download'], ['role_run', 'Run'], ['role_send', 'Send'], ['role_install', 'Install'], ['ordinary_program', 'Ordinary']];
const LOCAL_URL = /:\/\/(localhost|127\.|0\.0\.0\.0|\[::1\]|host\.docker\.internal)/i;
const givenUrl = args => /[a-z][a-z0-9+.-]*:\/\//i.test(args) && !LOCAL_URL.test(args);

/** The roles of one program of a step, from the lists as they are on the page: [['Run', 'interpreter'], …]. */
export function rolesOf(s, program, line) {
  const out = [];
  for (const [key, name] of ROLE_LISTS) {
    const cands = key === 'role_install' ? [line] : key === 'role_send' ? [line, program] : [program];
    const hit = on(s, key).find(r => cands.some(c => matches(key, r, c)));
    if (hit) out.push([name, key === 'role_run' ? hit.value_text || 'interpreter' : '']);
  }
  return out;
}

/**
 * A command as the rules read it, step by step. A step is what runs one after the other: a new line,
 * `;`, `&&` and `||` start one; a pipe joins programs inside it. A program run inside another one
 * (`$(…)`, `<(…)`, `sh -c '…'`) belongs to the step it is in, marked `inside`. Code a program runs (a
 * heredoc, `-c`, `-e`) is given to the step of the first program that runs code and takes it.
 */
export function stepsOf(x, s) {
  const segs = x.cmd_segments || [], steps = [];
  for (const g of segs) {
    const line = (g.sudo ? 'sudo ' : '') + g.program + (g.args ? ' ' + g.args : '');
    const prog = { program: g.program, line, inside: g.depth > 0, roles: rolesOf(s, g.program, line), url: givenUrl(g.args || '') };
    if (g.depth > 0 && steps.length) steps[steps.length - 1].programs.push(prog);
    else if (g.op_before === '|' && steps.length) { const st = steps[steps.length - 1]; st.programs.push(prog); st.pipe = true; }
    else steps.push({ op: g.op_before || '', programs: [prog], pipe: false, code: [] });
  }
  const code = [...(x.cmd_code || [])];
  for (const st of steps) {
    const p = st.programs.find(q => q.roles.some(r => r[0] === 'Run') && /<heredoc>|(^| )-[A-Za-z]*[ce]( |$)/.test(q.line));
    if (p && code.length) st.code.push(code.shift());
  }
  return { steps, code, parsed: x.cmd_parse_ok !== false };
}

/** The Download and run answer, with its reason in a few words. `d` is [what matched, 'pipe' or 'substitution'] of ag_download_run. */
export function downloadAnswer(d, steps, s) {
  if (d && d[0]) return { yes: true, why: d[1] === 'pipe' ? 'A program that fetches pipes into one that runs code.' : 'A program that runs code is given what a fetch returns.', what: d[0] };
  const progs = steps.flatMap(st => st.programs), any = s.num('download_any_url') > 0;
  const fetches = progs.some(p => p.roles.some(r => r[0] === 'Fetch' || r[0] === 'Download') || (any && p.url));
  return { yes: false, why: fetches ? 'A step fetches, but no program that runs code takes what it fetched.' : 'No step fetches anything.' };
}

/** Programs given a URL that have no role: the page offers to add them to Fetch. */
export const roleless = steps => [...new Set(steps.flatMap(st => st.programs).filter(p => p.url && !p.roles.length).map(p => p.program))];

/**
 * What each rule makes of the call: the kinds that recognise it, part by part ("Actions › Install or run"),
 * and the exceptions that take it out. `parts` are the parts of each rule.
 */
export function perRule(parts, s, x, call, d) {
  const out = {};
  for (const [rule, list] of Object.entries(parts)) {
    const hits = list.flatMap(part => explain(part, s, x, call, '', { download: d }).map(h => ({ ...h, part: part.title })));
    out[rule] = { on: hits.filter(h => h.on && !h.except).map(h => `${h.part} › ${h.label}`), except: hits.filter(h => h.except).map(h => `${h.part} › ${h.label}`), off: hits.filter(h => !h.on && !h.except).map(h => `${h.part} › ${h.label}`) };
  }
  return out;
}
