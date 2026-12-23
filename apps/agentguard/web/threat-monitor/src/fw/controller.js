// The Settings pages of the rule framework (timeplus-io/apps#217): their state, their reads, what each control does, and
// the save. main.js routes #settings/<page> here, hands over the clicks on [data-fw] and what is typed or chosen in
// [data-fwin], and draws what draw() returns. A change is kept on the page (draft.js) until Save; nothing else writes.
import { vocabSQL, sourcesSQL, patternRowsSQL, rulesSQL, rulePatternsSQL, unknownSQL, ADDS, ADD, VIEW_FACTS } from './model.js';
import { toForm, patternText, defineText, edit, condition, earlier, hasComments, timeOf, inOrder } from './language.js';
import { Settings, NAME, nameIn, valueError, needsOf, namesOf, usedBy, checkSQL, saveVocabSQL, saveSourcesSQL, saveRulesSQL, saveRulePatternsSQL, rebuildSQL, compiledSQL, rebuilt, rollupSQL, inRollup, said, isLate } from './draft.js';
import { draw, head, PAGES } from './view.js';
import { events, trial, explain } from './trial.js';
import { SAMPLE } from './testview.js';

export const START = { pattern: 'PATTERN new_pattern:\n  page\n  THEN WITHIN 10m risky', define: 'DEFINE new_name: fetch WHERE host = example.com' };
const DEBOUNCE = 350, CONTROL = /[\u0000-\u001f\u007f]/;

// 'line 3: expected …' as the page says it; line 0 is where the text ends
const lineSaid = m => /^line 0: /i.test(m) ? 'At the end of the text: ' + m.slice(8).replace(/, found ""$/, '') : m.charAt(0).toUpperCase() + m.slice(1);

export function createController({ rows, db, render, store = null, wait = ms => new Promise(r => setTimeout(r, ms)), later = setTimeout }) {
  const set = new Settings(), KEPT = 'agentguard.settings.' + db;
  const ui = { open: {}, more: {}, tab: '', unknown: null, text: {}, err: {}, tabs: {}, formok: {}, late: {}, gone: {} };
  const bar = { busy: false, error: '', status: '', done: false, behind: false };
  const checks = new Map();       // the last answer of ag_compile for a sentence: key -> { token, answer, error, rows }
  let loaded = false, readAt = 0, timer = null, running = null;
  const st = { settings: set, ui, bar, get fw() { return loaded ? set.saved : null; } };

  // ---- reading ----
  async function read() {
    const [vocab, sources, patterns, rules, rulePatterns] = await Promise.all([vocabSQL, sourcesSQL, patternRowsSQL, rulesSQL, rulePatternsSQL].map(f => rows(f(db))));
    set.load({ vocab, sources, patterns, rules, rulePatterns }); readAt = Date.now();
  }
  async function load() {
    try {
      await read(); ui.error = '';
      if (!loaded) { loaded = true; const kept = store && store.getItem(KEPT); if (kept && set.restore(kept)) ui.restored = true; }
      check();
    } catch (e) { if (!loaded) ui.error = 'The settings of the framework could not be read: ' + (e.message || e) + '.'; }
    render();
  }
  // What a page reads when it is opened: Actions, the programs and tools that fit no action; Patterns, whether the rows in
  // force are those of the saved sentences (a rebuild that failed). The settings above do not wait for it.
  async function enter(page) {
    if (loaded && Date.now() - readAt > 10000 && !bar.busy) await load();
    if (page === 'patterns' && loaded && !bar.busy) {
      try { bar.behind = !rebuilt(set.stored.patterns, await rows(compiledSQL(db)), set.stored.sources); if (bar.behind) render(); } catch { /* the page shows the rows in force all the same */ }
    }
    if (page !== 'actions') return;
    try { ui.unknown = { rows: (await rows(unknownSQL(db))).map(r => ({ name: String(r.name), times: Number(r.times), sessions: Number(r.sessions), last: r.last, tool: r.tool === true || Number(r.tool) === 1 || r.tool === 'true' })) }; }
    catch (e) { ui.unknown = { error: String(e.message || e) }; }
    render();
  }

  // ---- the check of the sentences ----
  const keyOf = (kind, name) => set.fresh.some(f => f.id === name) ? name : `${kind}:${name}`;
  /** A sentence by its key: `pattern:x`, `define:x`, or the id of a new one. */
  function sentence(key) {
    const f = set.fresh.find(x => x.id === key);
    if (f) return { key, kind: f.kind, name: nameIn(f.text), text: f.text, saved: '', fresh: true, enabled: true };
    const kind = key.slice(0, key.indexOf(':')), name = key.slice(kind.length + 1), now = set.fw.sources.find(s => s.kind === kind && s.name === name), was = (set.stored.sources || []).find(s => s.kind === kind && s.name === name);
    return now ? { key, kind, name, text: now.text, saved: was ? was.text : '', fresh: false, enabled: now.enabled } : null;
  }
  const changedKeys = () => [...Object.values(set.changed.sources).map(d => `${d.row.kind}:${d.row.name}`), ...set.fresh.map(f => f.id)];
  // the names a sentence can use: the saved ones, with the changes of this page that compile
  const defines = except => set.fw.sources.filter(s => s.kind === 'define' && s.enabled && (s.fresh || `define:${s.name}`) !== except).map(s => {
    const key = s.fresh || `define:${s.name}`, c = checks.get(key), stored = (set.stored.sources || []).find(x => x.kind === 'define' && x.name === s.name);
    return (stored && stored.text === s.text) || (c && c.text === s.text && !c.error) ? s.text : stored ? stored.text : '';
  }).filter(Boolean).join('\n');
  const names = () => namesOf(set.fw, VIEW_FACTS);
  const question = s => checkSQL(s.kind, s.text, defines(s.kind === 'define' ? s.key : ''), names());
  // what the server does not know: one sentence, its name, and names that are taken
  function ownError(s) {
    const n = nameIn(s.text), head = s.kind === 'pattern' ? 'PATTERN' : 'DEFINE';
    if (!n) return `Start with ${head} and a name: ${head} ${s.name || 'my_' + (s.kind === 'pattern' ? 'pattern' : 'name')}: (small letters, digits and _, at most 40)`;
    if (!s.fresh && n !== s.name) return `The name of a saved ${s.kind === 'pattern' ? 'pattern' : 'name'} stays: write ${head} ${s.name}:`;
    if (s.fresh && (set.stored.sources || []).some(x => x.name === n)) return `There is a ${n} already. Choose another name.`;
    if (s.fresh && set.fresh.some(f => f.id !== s.key && nameIn(f.text) === n)) return `Two new sentences are named ${n}.`;
    if (s.kind === 'define' && s.fresh && (names().includes('action:' + n) || names().includes('group:' + n))) return `${n} is an action or a group already. Choose another name.`;
    let f; try { f = toForm(s.text); } catch { return ''; }
    if (f.patterns.length + f.defines.length !== 1 || !(s.kind === 'pattern' ? f.patterns : f.defines).length) return `One sentence here: a single ${head}.`;
    return '';
  }
  async function ask(s) {
    const token = question(s), own = ownError(s);
    let answer = null, error = '', broken = false;
    try { answer = JSON.parse((await rows(token))[0].answer); if (!answer.ok) error = lineSaid(answer.error); }
    catch (e) { error = 'The text could not be checked: ' + said(e); broken = true; }
    if (own && (!answer || answer.ok || !/^(Line|At the end)/.test(error) || !nameIn(s.text))) error = own;
    const old = checks.get(s.key);
    checks.set(s.key, { token, text: s.text, answer: answer && answer.ok ? answer : null, error, broken, rows: answer && answer.ok ? inOrder(answer.rows) : old && old.rows });
  }
  const shown = () => Object.keys(ui.open).filter(k => ui.open[k] && /^(pattern|define):/.test(k));
  const stale = () => [...new Set([...changedKeys(), ...shown()])].map(sentence).filter(s => s && (!checks.has(s.key) || checks.get(s.key).token !== question(s)));
  // names first: a pattern is checked with the names that compile
  async function runChecks() {
    for (let i = 0; i < 4; i++) {
      const all = stale(); if (!all.length) return;
      const d = all.filter(s => s.kind === 'define'); await Promise.all((d.length ? d : all).map(ask));
      if (all.every(s => (checks.get(s.key) || {}).broken)) return;       // no answer from the server: asked again with the next change
    }
  }
  function check() {
    if (timer) clearTimeout(timer);
    if (!stale().length) return;
    timer = later(async () => { timer = null; if (running) await running; running = runChecks(); await running; running = null; render(); if (stale().some(s => !(checks.get(s.key) || {}).broken)) check(); }, DEBOUNCE);
  }
  /** Why a sentence cannot be saved, or '' (also while it is checked). */
  const bad = key => { const s = sentence(key), c = checks.get(key); return s && c && c.text === s.text && s.enabled ? c.error : ''; };

  /** What the page draws of one sentence (patternview.js). */
  function editor(kind, name) {
    const s = sentence(keyOf(kind, name)), c = checks.get(s.key), fresh = c && c.text === s.text, error = fresh ? c.error : '';
    let form = null, syntax = '', saved = null; try { const f = toForm(s.text); form = kind === 'define' ? { name: f.defines[0].name, steps: [{ within: '', alts: [f.defines[0].item] }] } : { ...f.patterns[0] }; if (!form.steps) form = null; } catch (e) { syntax = lineSaid(e.message); }
    if (!form && !syntax) syntax = ownError(s);
    try { saved = s.saved ? toForm(s.saved).patterns[0] : null; } catch { /* an old sentence the page cannot read: no labels */ }
    const inForce = s.saved ? inOrder(set.saved.rowsOf(s.name)) : [], changed = s.fresh || s.text !== s.saved, stale = !!error && !!s.saved;
    const savedRows = inForce.length ? inForce : null, fw = stale ? set.saved : set.fw;
    return { ...s, tab: ui.tabs[s.key] || (s.fresh ? 'text' : 'form'), form, syntax, comments: hasComments(s.text) && !ui.formok[s.key], error, answer: fresh ? c.answer : null, checking: !fresh, late: !!ui.late[s.key], formNote: ui.err['form|' + s.key] || '',
      rows: error && !s.saved ? null : c && c.rows && (fresh || changed) && !error ? c.rows : !changed ? savedRows : c && c.rows, savedRows, stale, machineSteps: ((stale ? saved : form) || saved || {}).steps || [],
      names: fw.defines().filter(d => d.enabled).flatMap(d => { try { const { item } = toForm(d.text).defines[0]; return [{ name: d.name, action: item.action, tests: item.where.map(w => w.fact + w.op + w.value) }]; } catch { return []; } }) };
  }

  // ---- after a change ----
  function keep() { if (!store) return; try { if (set.dirty) store.setItem(KEPT, set.dump()); else store.removeItem(KEPT); } catch { /* full or blocked: the browser still asks before the page is left */ } }
  function changed() { bar.error = ''; bar.status = ''; bar.done = false; ui.restored = false; keep(); check(); }
  const err = (act, id, text) => { ui.err = text ? { ...ui.err, [`${act}|${id}`]: text } : Object.fromEntries(Object.entries(ui.err).filter(([k]) => k !== `${act}|${id}`)); return !!text; };
  const typed = (act, id) => String(ui.text[`${act}|${id}`] ?? '');
  const clear = (...keys) => { for (const k of keys) delete ui.text[k]; };

  function setText(key, text) { if (set.fresh.some(f => f.id === key)) set.setFresh(key, text); else { const s = sentence(key); if (s) set.sentence(s.kind, s.name, { text }); } changed(); }
  // a change made in the form is written into the text; back to the form of the saved text is back to that text
  function setForm(key, form) {
    const s = sentence(key), text = s.kind === 'define' ? defineText({ name: form.name, item: form.steps[0].alts[0] }) : patternText(form), same = t => { try { return JSON.stringify(toForm(t)) === JSON.stringify(toForm(text)); } catch { return false; } };
    setText(key, s.saved && same(s.saved) ? s.saved : text);
  }
  /** One change in the form: `key|op|path|value`. */
  function form(id, value) {
    const [key, op, path, given] = id.split('|'), ed = editor(sentence(key).kind, sentence(key).fresh ? key : sentence(key).name);
    if (!ed.form || ed.comments) return;
    let v = given ?? value;
    if (op === 'within' || op === 'timeswithin') {
      if (given === undefined) { v = timeOf(value); ui.err = v === null ? { ...ui.err, [id]: 'A number of minutes' } : Object.fromEntries(Object.entries(ui.err).filter(([k]) => k !== id)); if (v === null) return; }
      clear('form|' + id);
    }
    if (op === 'nocondition') v = Number(v);
    ui.menu = ''; ui.cond = ''; ui.naming = '';
    setForm(key, edit(ed.form, op, path, v ?? ''));
  }
  const split = id => { const i = id.indexOf('|'); return [id.slice(0, i), id.slice(i + 1)]; };

  // ---- adding and changing definitions ----
  const nameOf = id => id.startsWith('action:') ? id.slice(7) : id;
  function addValue(id) {
    const kinds = ADDS[id] || ADD, k = kinds.find(x => x[0] === ui.text[`addkind|${id}`]) || kinds[0], row = { gives: '', needs: '', ...k[2] }, more = typed('addmore', id).trim();
    if (row.kind === 'action') row.name = nameOf(id);
    row.value = row.op === 'matches' || row.op === 'finds' ? typed('addval', id) : typed('addval', id).trim();
    if (k[0] === 'program|is') { row.value = row.value.toLowerCase(); if (row.name === 'run') row.gives = ui.text[`addrun|${id}`] ?? 'shell'; }
    if (k[4] && k[4][0] === 'arg') { if (!/^[\w-]{1,60}$/.test(more)) return err('addval', id, 'Name the argument: letters, digits, _ and -'); row.part = 'arg:' + more; }
    if (k[4] && k[4][0] === 'gives') { if (!more || more.length > 60 || CONTROL.test(more) || (row.kind === 'install' ? !/^[a-z]+(\/[a-z]+)?$/.test(more) : more.includes('/'))) return err('addval', id, row.kind === 'install' ? 'Name the ecosystem, in small letters: npm' : 'Say what the pattern finds, without a slash'); row.gives = row.kind === 'secret' ? 'custom/' + more : more; }
    const e = valueError(row) || (set.fw.vocab.some(r => ['kind', 'name', 'part', 'op', 'value', 'needs'].every(f => r[f] === row[f])) ? 'It is there already.' : '');
    if (err('addval', id, e)) return true;
    set.vocab(row); clear(`addval|${id}`, `addmore|${id}`); changed();
    return false;
  }
  function addFact(id) {
    const t = f => typed('fact' + f, id), name = t('name').trim(), part0 = t('part') || 'line', arg = t('arg').trim(), op = t('op') || 'matches', takes = ui.text[`facttakes|${id}`] ?? 'yes', old = id.startsWith('action:') ? [] : set.fw.rowsAt(id);
    const value = op === 'any' ? '' : op === 'matches' ? t('value') : t('value').trim(), action = old[0] ? old[0].needs : nameOf(id), needs = action === 'call' ? '' : action, gives = takes === '=' ? t('word').trim() : takes;
    let e = !NAME.test(name) ? 'Name the fact in small letters, digits and _: table' : part0 === 'arg:' && !/^[\w-]{1,60}$/.test(arg) ? 'Name the argument: letters, digits, _ and -' : valueError({ kind: 'fact', part: part0, op, value });
    if (!e && takes === '=' && (!gives || CONTROL.test(gives) || gives.length > 200)) e = 'Give the word the fact takes.';
    if (!e && takes === '$1') { let n = 0; if (op === 'matches') n = new RegExp(value.replace(/^\(\?i\)/, '') + '|').exec('').length - 1; if (!n) e = 'The captured piece needs a pattern (matches) with a group: table (\\w+)'; }
    const row = { kind: 'fact', name, part: part0 === 'arg:' ? 'arg:' + arg : part0, op, value, gives, needs };
    if (!e && set.fw.vocab.some(r => !old.some(o => o.i === r.i) && ['kind', 'name', 'part', 'op', 'value', 'needs'].every(f => r[f] === row[f]))) e = 'It is there already.';
    if (err('fact', id, e)) return;
    set.off(old); set.vocab(row); ui.fact = ''; clear(...['name', 'part', 'arg', 'op', 'value', 'takes', 'word'].map(f => `fact${f}|${id}`)); changed();
  }
  function openFact(id) {
    ui.fact = ui.fact === id ? '' : id; ui.err = {};
    const [r] = id && !id.startsWith('action:') ? set.fw.rowsAt(id) : []; if (!r || !ui.fact) return;
    const arg = r.part.startsWith('arg:'), takes = ['yes', '', '$1'].includes(r.gives) ? r.gives : '=';
    for (const [f, v] of [['name', r.name], ['part', arg ? 'arg:' : r.part], ['arg', arg ? r.part.slice(4) : ''], ['op', r.op], ['value', r.value], ['takes', takes], ['word', takes === '=' ? r.gives : '']]) ui.text[`fact${f}|${id}`] = v;
  }
  function addGroup(name) {
    const v = typed('group', name).trim(), fw = set.fw;
    const e = !NAME.test(v) ? 'A group is one word in small letters: risky' : ['any', 'call'].includes(v) || fw.actions().some(a => a.name === v) || fw.defines().some(d => d.name === v) ? `${v} is another name already.` : fw.vocab.some(r => r.kind === 'action' && r.name === name && r.part === 'group' && r.value === v) ? 'It is there already.' : '';
    if (err('group', name, e)) return;
    set.vocab({ kind: 'action', name, part: 'group', op: '', value: v }); clear(`group|${name}`); changed();
  }
  function setTarget(name, value) {
    const old = set.fw.vocab.filter(r => r.kind === 'action' && r.name === name && r.part === 'target');
    if (old.length === 1 && old[0].value === value) return;
    set.off(old); if (value) set.vocab({ kind: 'action', name, part: 'target', op: '', value }); changed();
  }
  const ruleNameError = (name, id) => !name ? 'Give the rule a name.' : name.length > 60 ? 'A name has at most 60 characters.' : CONTROL.test(name) ? 'A name holds no tab and no line break.' : set.fw.ruleList().some(r => r.enabled && r.id !== id && r.name.trim().toLowerCase() === name.toLowerCase()) ? `There is a rule ${name} already. Choose another name.` : '';
  const aboutError = text => text.length > 400 ? 'A description has at most 400 characters.' : CONTROL.test(text) ? 'A description holds no tab and no line break.' : '';
  function unknown(name, how, to) {
    const u = ((ui.unknown || {}).rows || []).find(r => r.name === name), tool = u && u.tool, row = { part: tool ? 'tool' : 'program', op: 'is', value: name };
    if (how === 'known') set.vocab({ kind: 'action', name: 'call', part: 'known', op: '', value: name });
    else if (how === 'new') { set.startAction(row); ui.goto = 'fwnew'; }
    else set.vocab({ kind: 'action', name: to, ...row });
    changed();
  }
  function add(kind) { const id = `new${Date.now().toString(36)}${set.fresh.length}`; set.fresh.push({ id, kind, text: START[kind], start: START[kind] }); set.touch(); ui.goto = id; check(); }

  // ---- the Test page ----
  async function test() {
    if (ui.test && ui.test.busy) return;
    const text = ui.text['calls|'] ?? SAMPLE, read = events(text), last = ui.test || {};
    if (read.error) { ui.test = { ...last, error: read.error }; render(); return; }
    ui.test = { ...last, busy: true, error: '', note: '' }; render();
    try {
      const got = await trial({ db, query: rows, events: read.events });
      ui.test = { of: text, result: explain(got, set.saved), note: set.dirty ? 'This is with the settings as they are saved, without the changes you did not save yet.' : '' };
    } catch (e) { ui.test = { ...last, busy: false, error: 'The calls could not be checked: ' + said(e) }; }
    render();
  }

  // ---- what each button does ----
  function click(b) {
    const { fw: act, id = '' } = b.dataset;
    const [first, rest] = split(id), pat = id.slice(id.indexOf('|') + 1);
    switch (act) {
      case 'open': ui.open = { ...ui.open, [id]: !ui.open[id] }; check(); break;
      case 'more': ui.more = { ...ui.more, [id]: !ui.more[id] }; break;
      case 'tab': ui.tab = id; break;
      case 'edtab': ui.tabs = { ...ui.tabs, [first]: rest }; ui.menu = ''; ui.cond = ''; break;
      case 'check': return test();
      case 'syntax': ui.syntax = !ui.syntax; break;
      // patterns
      case 'flip': { const s = sentence('pattern:' + id); set.sentence('pattern', id, { enabled: !s.enabled }); changed(); break; }
      case 'flipname': { const s = sentence('define:' + id); set.sentence('define', id, { enabled: !s.enabled }); changed(); break; }
      case 'newpattern': add('pattern'); break;
      case 'newname': add('define'); break;
      case 'dropfresh': set.dropFresh(id); checks.delete(id); changed(); break;
      case 'theirs': delete ui.late[id]; { const s = sentence(id); setText(id, s.saved); } break;
      case 'formok': ui.formok = { ...ui.formok, [id]: true }; break;
      case 'form': form(id); break;
      case 'menu': ui.menu = ui.menu === id ? '' : id; ui.naming = ''; break;
      case 'naming': ui.naming = id; break;
      case 'nameit': { const v = typed('naming', id).trim(); if (err('naming', id, NAME.test(v) ? '' : 'One word in small letters: first')) break; clear('naming|' + id); form(`${first}|label|${rest}|${v}`); break; }
      case 'cond': ui.cond = ui.cond === id ? '' : id; ui.err = {}; break;
      case 'condadd': { const s = sentence(first), ed = editor(s.kind, s.fresh ? first : s.name);
        try { const c = condition(typed('condfact', id), ui.text['condop|' + id] || '=', typed('condvalue', id), earlier(ed.form, rest)); clear('condfact|' + id, 'condvalue|' + id, 'condop|' + id); err('cond', id, ''); form(`${first}|condition|${rest}`, c); } catch (e) { err('cond', id, e.message); } break; }
      // definitions
      case 'offval': set.off(set.fw.rowsAt(id)); changed(); break;
      case 'onval': for (const r of set.fw.rowsAt(id)) set.vocab(r, true); changed(); break;
      case 'offcond': set.dropCondition(set.fw.rowsAt(id)); changed(); break;
      case 'addneeds': try { const n = needsOf(typed('needs', id)); set.addCondition(set.fw.rowsAt(b.dataset.rows || ''), n); clear('needs|' + id); ui.cond = ''; err('needs', id, ''); changed(); } catch (e) { err('needs', id, e.message); } break;
      case 'editval': ui.edit = id; ui.err = {}; break;
      case 'saveval': { const all = set.fw.rowsAt(id), v = ui.text['editval|' + id] ?? (all[0] || {}).value, e = !all.length ? '' : valueError({ ...all[0], value: v });
        if (err('editval', id, e)) break; if (all.length && v !== all[0].value) { set.replace(all, ['matches', 'finds'].includes(all[0].op) ? v : v.trim()); changed(); } clear('editval|' + id); ui.edit = ''; break; }
      case 'addval': addValue(id); break;
      case 'addknown': { const v = typed('known', id).trim(), e = valueError({ value: v }) || (/\s/.test(v) ? 'A program or a tool is one word.' : set.fw.known().includes(v) ? 'It is there already.' : ''); if (err('known', id, e)) break; set.vocab({ kind: 'action', name: 'call', part: 'known', op: '', value: v }); clear('known|' + id); changed(); break; }
      case 'addnot': try { const v = needsOf(typed('not', id)), name = nameOf(id); set.vocab({ kind: 'action', name, part: 'not', op: '', value: v }); clear('not|' + id); ui.cond = ''; err('not', id, ''); changed(); } catch (e) { err('not', id, e.message); } break;
      case 'addgroup': addGroup(id); break;
      case 'fact': openFact(id); break;
      case 'addfact': addFact(id); break;
      case 'newaction': set.startAction(); ui.goto = 'fwnew'; break;
      case 'dropaction': { const by = set.action && set.action.name === id ? [] : usedBy(set.fw, [id]); if (err('label', id, by.length ? `${by.join(', ')} ${by.length > 1 ? 'use' : 'uses'} it: change ${by.length > 1 ? 'them' : 'it'} first.` : '')) break; set.dropAction(id); changed(); break; }
      case 'unknownknown': unknown(id, 'known'); break;
      case 'unknownnew': unknown(id, 'new'); break;
      case 'unadd': for (const [key, d] of Object.entries(set.changed.vocab)) if (d.row.value === id && d.row.enabled) delete set.changed.vocab[key]; set.touch(); changed(); break;
      // rules
      case 'offpattern': ui.gone = { ...ui.gone, [first]: [...(ui.gone[first] || []), pat] }; set.severity(first, pat, 'off'); changed(); break;
      case 'putpattern': { const was = (set.at.rulePatterns.get(first + '\u0000' + pat) || {}).severity; ui.gone = { ...ui.gone, [first]: (ui.gone[first] || []).filter(p => p !== pat) }; set.severity(first, pat, was && was !== 'off' ? was : 'critical'); changed(); break; }
      case 'addpattern': { const p = typed('addpattern', id); if (err('addpattern', id, p ? '' : 'Choose a pattern first.')) break; ui.gone = { ...ui.gone, [id]: (ui.gone[id] || []).filter(x => x !== p) }; set.severity(id, p, 'critical'); clear('addpattern|' + id); changed(); break; }
      case 'newrule': ui.newrule = !ui.newrule; clear('newrulename|', 'newruleabout|'); ui.err = {}; if (ui.newrule) ui.goto = 'fwnew'; break;
      case 'addrule': { const name = typed('newrulename', '').trim(), about = typed('newruleabout', '').trim(); if (err('newrulename', '', ruleNameError(name) || aboutError(about))) break; ui.tab = set.newRule(name, about); ui.newrule = false; clear('newrulename|', 'newruleabout|'); changed(); break; }
      case 'droprule': set.rule(id, { enabled: false }); ui.tab = ''; changed(); break;
      // the bar
      case 'discard': set.discard(); Object.assign(ui, { text: {}, err: {}, late: {}, gone: {}, formok: {}, cond: '', menu: '', edit: '', fact: '', naming: '' }); changed(); break;
      case 'save': return save();
      case 'rebuild': return save(true);
      default: return;
    }
    render();
  }
  /** What is typed, on every key: kept, so that a redraw shows it. The text of a pattern is checked while it is written. */
  function input(el) {
    const { fwin: act, id = '' } = el.dataset;
    if (act === 'text') { delete ui.late[id]; setText(id, el.value); return; }
    ui.text[`${act}|${id}`] = el.value;
  }
  /** What is chosen in a list, or typed when its box is left. */
  function change(el) {
    const { fwin: act, id = '' } = el.dataset, v = el.value, [first, pat] = split(id);
    ui.text[`${act}|${id}`] = v;
    switch (act) {
      case 'form': form(id, v); break;
      case 'severity': clear(`${act}|${id}`); set.severity(first, pat, v); changed(); break;
      case 'rulename': if (err('rulename', id, ruleNameError(v.trim(), id))) break; clear(`${act}|${id}`); set.rule(id, { name: v.trim() }); changed(); break;
      case 'ruleabout': if (err('ruleabout', id, aboutError(v.trim()))) break; clear(`${act}|${id}`); set.rule(id, { description: v.trim() }); changed(); break;
      case 'target': if (v === 'arg:') break; clear(`${act}|${id}`, `targetarg|${id}`); err('targetarg', id, ''); setTarget(id, v); break;
      case 'targetarg': if (err('targetarg', id, /^[\w-]{1,60}$/.test(v.trim()) ? '' : 'Name the argument: letters, digits, _ and -')) break; clear(`target|${id}`, `${act}|${id}`); setTarget(id, 'arg:' + v.trim()); break;
      case 'actname': case 'actmeaning': { clear(`${act}|${id}`); const a = set.action; if (a) set.nameAction(act === 'actname' ? v.trim() : a.label, act === 'actmeaning' ? v.trim() : a.meaning); changed(); break; }
      case 'label': case 'meaning': { const a = set.fw.actions().find(x => x.name === id), t = v.trim(); if (err('label', id, !t && act === 'label' ? 'Give the action a name.' : t.length > 200 || CONTROL.test(t) ? 'At most 200 characters, with no tab or line break.' : '')) break;
        clear(`${act}|${id}`); set.labelAction(id, act === 'label' ? t : a.label, act === 'meaning' ? t : a.meaning); changed(); break; }
      case 'unknownto': clear(`${act}|${id}`); if (v) unknown(id, 'to', v); break;
      case 'addkind': case 'factpart': case 'factop': case 'facttakes': case 'addpattern': case 'addrun': case 'condop': break;
      default: return;      // a box with a button of its own waits for the button
    }
    render();
  }

  // ---- saving ----
  async function until(test, seconds = 12, every = 500) { for (const end = Date.now() + seconds * 1000; ;) { if (await test()) return true; if (Date.now() >= end) return false; await wait(every); } }
  const PARTS = { vocab: ['the definitions', saveVocabSQL], sources: ['the patterns and names', saveSourcesSQL], rules: ['the rules', saveRulesSQL], rulePatterns: ['the patterns of the rules', saveRulePatternsSQL] };
  const idOf = (k, r) => k === 'vocab' ? [r.kind, r.name, r.part, r.op, r.value, r.needs].join('\u0000') : k === 'sources' ? r.kind + '\u0000' + r.name : k === 'rules' ? r.rule_id : r.rule_id + '\u0000' + r.pattern;
  /** Every saved sentence compiled and its rows written; true when the rows in force are those of the sentences. */
  async function rebuild() {
    for (let i = 0; i < 2; i++) {
      await rows(rebuildSQL(db));
      let ok = false;
      await until(async () => { const [now, compiled] = await Promise.all([rows(patternRowsSQL(db)), rows(compiledSQL(db))]); return (ok = rebuilt(now, compiled, set.stored.sources)); }, 5);
      if (ok) return true;
    }
    return false;
  }
  async function save(only = false) {
    if (bar.busy) return;
    Object.assign(bar, { busy: true, error: '', status: 'Saving…', done: false }); ui.restored = false; render();
    const done = [], fail = []; let written = [], needs = only || bar.behind, stop = '', late = false;
    try {
      if (!only) { if (timer) { clearTimeout(timer); timer = null; } if (running) await running; await runChecks(); }
      const cannot = changedKeys().filter(k => (checks.get(k) || {}).broken); if (cannot.length) throw new Error(checks.get(cannot[0]).error);
      const all = only ? {} : set.ready(bad);
      if (!only && !needs && !Object.values(all).some(l => l.length)) throw new Error('Nothing can be saved yet: ' + (set.actionError || 'the changes have an error.'));
      for (const k of ['vocab', 'sources', 'rules', 'rulePatterns']) {
        const list = all[k] || [];
        if (list.length) {
          try { await rows(PARTS[k][1](db, list)); } catch (e) { fail.push(k); stop = said(e); if (isLate(e)) { stop = stop.replace(/: load (it|them) again$/, ''); late = true; await meanwhile(); } break; }
          // the write is there once it can be read; only then does the next part build on it
          const readable = await until(async () => { await read(); return list.every(d => { const s = set.at[k].get(idOf(k, d.row)); return s && set.settled(k, idOf(k, d.row), d.row); }); });
          for (const d of list) { const key = idOf(k, d.row), left = set.changed[k][key], s = set.at[k].get(key); if (left && s) left.base = Number(k === 'sources' ? s.version : s.at) || 0; }
          if (!readable) { fail.push(k); stop = 'the server took it, but it cannot be read back yet: save again in a moment'; break; }
          done.push(k); if (k === 'vocab') written = list.map(d => d.row);
          if (k === 'sources') { needs = true; ui.formok = {}; ui.late = {}; }
        }
        if (k === 'sources' && needs) {
          bar.status = 'Putting the patterns in force…'; render();
          try { bar.behind = !(await rebuild()); } catch (e) { bar.behind = true; stop = said(e); }
          await read();
          if (bar.behind) { fail.push('rebuild'); stop = stop || 'their rows are not written yet'; break; }
          done.push('rebuild');
        }
      }
    } catch (e) { fail.push(''); stop = stop || said(e); }
    keep(); check(); ui.gone = {};
    const what = done.filter(k => PARTS[k]).map(k => PARTS[k][0]), list = l => l.length > 1 ? l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1] : l[0];
    if (fail.length) {
      const at = fail[0], first = at === 'rebuild' ? 'The patterns are saved, but the rules still run their old version' : at ? `Not saved: ${PARTS[at][0]}` : 'Not saved';
      bar.error = `${first}, because ${stop.replace(/\.$/, '')}.${what.length && at !== 'rebuild' ? ` Saved before that: ${list(what)}.` : ''}${at === 'rebuild' ? ' Try again below.' : late ? ' Their version is read now, and your changes are kept over it: Save writes yours, Discard keeps theirs.' : ' Your changes are kept here.'}`;
    }
    // a definition is in use once the roll-up the running views read holds it (a task writes it every 5 seconds)
    if (written.length) {
      bar.status = 'Saved. Waiting until the running rules read it…'; render();
      const after = Math.max(...written.map(r => Number((set.at.vocab.get(idOf('vocab', r)) || {}).at) || 0));
      let ok = false; try { ok = await until(async () => inRollup((await rows(rollupSQL(db)))[0], written, after), 30, 1000); } catch (e) { stop = said(e); }
      if (!ok) { bar.error = [bar.error, 'The definitions are saved, but the running rules do not read them yet: the roll-up (task_vocab_current) does not hold them after 30 seconds.'].filter(Boolean).join(' '); bar.status = ''; }
      else bar.status = 'Saved and in use.';
    } else bar.status = done.length ? 'Saved and in use.' : '';
    if (fail.length && done.length && bar.status) bar.status = `${list(what.length ? what : ['the patterns'])} saved and in use.`.replace(/^t/, 'T');
    bar.done = !bar.error && !!done.length; bar.busy = false; render();
  }
  // someone else saved first: their rows are read, and the changes of this page stay over them until Save or Discard
  async function meanwhile() {
    await read();
    for (const [k, theirs] of set.conflicts()) if (k === 'sources' && theirs) ui.late[`${theirs.kind}:${theirs.name}`] = true;
    set.rebase();
  }

  const drawBar = () => {
    const changes = loaded ? set.changes(bad) : [], ready = loaded && changes.length ? set.ready(bad) : {}, can = Object.values(ready).some(l => l.length);
    const status = bar.status || (ui.restored && changes.length ? 'These changes were not saved when the page was left. They are kept until you save or discard them.' : '');
    return changes.length || bar.error || status || bar.behind || bar.busy ? { changes, can, busy: bar.busy, error: bar.error, status, done: bar.done, behind: bar.behind && !bar.busy } : null;
  };
  return {
    st, load, enter, click, input, change, save,
    /** Open one item of a page (a link named it): 'action:call'. */
    open(id) { ui.open = { ...ui.open, [id]: true }; },
    /** Show one rule on the Rules page (a link named it). */
    tab(id) { ui.tab = id; },
    head: page => head(page),
    draw: (page, only) => draw(page, loaded ? set.fw : null, ui, only, !loaded ? {} : { saved: set.saved, choices: set.fw.choices(), facts: set.fw.factNames(), editor, fresh: set.fresh, action: set.action, actionError: set.actionError, bar: drawBar() }),
    pages: PAGES,
    /** Another page opens: that a save is in use was said on the page of the save. */
    leave() { if (bar.done) Object.assign(bar, { status: '', done: false }); },
    /** Which pages hold a change that is not saved. */
    unsaved: () => new Set(loaded ? set.changes(bad).map(c => c.page) : []),
    /** The part of the page to show after it is drawn (a form that was just opened), once. */
    takeGoto() { const g = ui.goto; ui.goto = ''; return g; },
    get dirty() { return loaded && (set.dirty || bar.busy); },
    editor, runChecks,
  };
}
