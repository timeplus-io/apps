// "Not recognised" on the Observed tab of a threat (timeplus-io/apps#163). A list can only be
// extended by someone who knows what is missing: for each recognise step the rule reads, what passed
// it unrecognised in the time range. The hints only rank a list; they raise no finding. The action
// adds the value to a list, as adding it on Settings does, and saves it at once. Pure.
import { esc } from './evidence.js';
import { LISTS } from './parts.js';
import { toolShort } from './rules.js';

/** The lists of each rule, in the order they are shown. */
export const WHICH = { 'rp-001': ['programs', 'tools', 'nothing'], 'rp-002': ['nothing'], 'rp-003': ['programs', 'nothing'], 'rp-004': ['programs', 'nothing'] };
const ROLES = ['role_fetch', 'download_program', 'role_run', 'role_send', 'role_install', 'ordinary_program'];

/** The programs some list already knows: every role, the first word of each installer, and those marked ordinary. */
export function knownPrograms(s) {
  const out = new Set();
  for (const k of ROLES) for (const r of s.items(k)) if (r.enabled !== false && (r.form || 'name') === 'name') out.add(String(r.value).split(' ')[0].replace(/^sudo$/, ''));
  out.delete('');
  return [...out].sort();
}
/** The tools part of the agent, lower case. */
export const internalTools = s => s.items('role_internal').filter(r => r.enabled !== false).map(r => String(r.value).toLowerCase());

const opt = (v, label) => `<option value="${esc(v)}">${esc(label)}</option>`;
const kindOpts = key => (LISTS[key].kinds || []).map(k => opt(`${key}|${k[0]}`, k[1])).join('');

/**
 * The card. `nr`: { loading, error, programs, tools, nothing } (rows of the three queries), `note`
 * the result of the last action.
 */
export function drawUnrecognised(rule, nr) {
  if (!nr) return '';
  const which = WHICH[rule], parts = [];
  if (nr.loading) parts.push('<p class="mut">Reading…</p>');
  if (nr.error) parts.push(`<p class="bad">${esc(nr.error)}</p>`);
  const row = (id, name, sub, hint, select) => `<li><span class="nrname"><code>${esc(name)}</code>${sub ? ` <span class="mut">${esc(sub)}</span>` : ''}${hint ? ` <span class="tag">${esc(hint)}</span>` : ''}</span>
    <span class="row gap"><select data-nr="${esc(id)}" aria-label="Add ${esc(name)} to">${select}</select><button class="btn sm" type="button" data-act="nradd" data-id="${esc(id)}" data-value="${esc(name)}">Add</button></span></li>`;
  if (which.includes('programs') && nr.programs) parts.push(`<h3>Programs no list knows</h3><p class="mut">The first word of each command. A program given a URL that is not local, or an install word, comes first.</p>` +
    (nr.programs.length ? `<ul class="nrlist">${nr.programs.map(r => row('prog|' + r.program, r.program, `${r.n} ${Number(r.n) === 1 ? 'run' : 'runs'} · ${r.example}`,
      Number(r.with_url) ? 'Given a URL' : Number(r.installs) ? 'Install word' : '',
      opt('role_fetch|', LISTS.role_fetch.label) + opt('download_program|', LISTS.download_program.label) + opt('role_run|interpreter', LISTS.role_run.label) + opt('role_send|', LISTS.role_send.label) +
      (/ (install|add)( |$)/.test(r.example) ? opt('role_install|other/package', `${LISTS.role_install.label}: ${r.example.split(' ').slice(0, 2).join(' ')}`) : '') + opt('ordinary_program|', 'An ordinary program'))).join('')}</ul>` : '<p class="empty">Every program is known.</p>'));
  if (which.includes('tools') && nr.tools) parts.push(`<h3>Tools whose results were not outside content</h3><p class="mut">Tools that returned a long text, are not part of the agent, and were not treated as outside content.</p>` +
    (nr.tools.length ? `<ul class="nrlist">${nr.tools.map(r => row('tool|' + r.tool_name, r.tool_name, `${toolShort(r.tool_name) !== r.tool_name ? toolShort(r.tool_name) + ' · ' : ''}${r.n} results, about ${r.chars} characters`, '',
      kindOpts('outside_tool') + opt('role_internal|', LISTS.role_internal.label))).join('')}</ul>` : '<p class="empty">Nothing in this time range.</p>'));
  if (which.includes('nothing') && nr.nothing) parts.push(`<h3>Tool calls where nothing was read</h3><p class="mut">Calls with no command, URL, file or content. A long argument under a name no list knows is shown with it.</p>` +
    (nr.nothing.length ? `<ul class="nrlist">${nr.nothing.flatMap(r => (r.args && r.args.filter(Boolean).length ? r.args.filter(Boolean) : ['']).map(a => a
      ? row('arg|' + r.tool_name + '|' + a, a, `an argument of ${toolShort(r.tool_name)} · ${r.n} ${Number(r.n) === 1 ? 'call' : 'calls'}`, 'Long text',
        ['arg_command', 'arg_code', 'arg_url', 'arg_path', 'arg_content'].map(k => opt(k + '|', 'Argument: ' + LISTS[k].label)).join(''))
      : `<li><span class="nrname"><code>${esc(r.tool_name)}</code> <span class="mut">${r.n} ${Number(r.n) === 1 ? 'call' : 'calls'}, no long argument</span></span></li>`)).join('')}</ul>` : '<p class="empty">Nothing in this time range.</p>'));
  return `<section class="card nr"><h2>Not recognised</h2><p class="lead">What passed unrecognised. A list can only learn what you add; the order is a hint, never a finding.</p>${nr.note ? `<p class="mut" role="status">${esc(nr.note)}</p>` : ''}${parts.join('')}</section>`;
}

/**
 * The row an action adds. `choice` is "key|kind" from the select, `value` the program, tool or
 * argument name, `example` the command (for an installer: its first two words).
 */
export function rowOf(choice, value, example = '') {
  const [key, kind] = String(choice).split('|');
  if (!LISTS[key]) throw new Error('unknown list ' + key);
  const v = key === 'role_install' ? String(example).split(' ').slice(0, 2).join(' ') : key === 'role_internal' ? String(value).toLowerCase() : String(value);
  return { key, value: v, value_text: kind || '', form: 'name', enabled: true, note: 'added from Not recognised' };
}
