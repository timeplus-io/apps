// The definition of the rules (timeplus-io/apps#217, #224): its state, its reads, what each control does, and the save.
// main.js says which place is open (place()), hands over the clicks on [data-fw] and what is typed or chosen in
// [data-fwin], and draws what draw() returns. A change is kept on the page (draft.js) until Save; nothing else writes.
// A new rule is written apart from the changes of the other rules: Create rule saves the rule and nothing else.
import { vocabSQL, sourcesSQL, patternRowsSQL, rulesSQL, rulePatternsSQL, unknownSQL, guessOf, KNOWN, ADDS, ADD, NAMES, VIEW_FACTS } from './model.js';
import { toForm, edit, partAt, condition, condText, condShown, earlier, hasComments, timeOf, inOrder, itemsOf } from './language.js';
import { Settings, NAME, nameIn, valueError, needsOf, namesOf, usedBy, checkSQL, saveVocabSQL, saveSourcesSQL, saveRulesSQL, saveRulePatternsSQL, rebuildSQL, compiledSQL, rebuilt, rollupSQL, inRollup, said, isLate, fileText, plainAct, vkey, leaveOut, LEFT_OUT } from './draft.js';
import { draw } from './view.js';
import { matchRows, pastSays, link, MANY } from './patternview.js';
import { naming } from './patternsql.js';
import { events, trial, parts } from './trial.js';
import { past, draft, changeOf, lineOf, commandOf, DAYS } from './past.js';

const DEBOUNCE = 350, TYPING = 600, KEEP = 5 * 60000, CONTROL = /[\u0000-\u001f\u007f]/, NEW = 'new';

// 'line 3: expected …' as the page says it; line 0 is where the text ends
const lineSaid = m => /^line 0: /i.test(m) ? 'At the end of the text: ' + m.slice(8).replace(/, found ""$/, '') : m.charAt(0).toUpperCase() + m.slice(1);

// A shipped sentence is stored on one line, in the columns of rules/patterns.agp: the page shows it a step to a line. One with line breaks or comments, and what was saved here, stays as it was written
const laidOut = text => { if (/[\n#]/.test(text)) return text; try { const f = toForm(text), out = fileText(f); return f.patterns.length === 1 && JSON.stringify(toForm(out)) === JSON.stringify(f) ? out : text; } catch { return text; } };

export function createController({ rows, db, render, store = null, go = () => {}, wait = ms => new Promise(r => setTimeout(r, ms)), later = setTimeout }) {
  const main = new Settings(), make = new Settings(), KEPT = new Map([[main, 'agentguard.settings.' + db], [make, 'agentguard.newrule.' + db]]);
  for (const s of [main, make]) s.bar = { busy: false, error: '', status: '', done: false };
  let set = main, at = { page: '', rule: '', pattern: '' };
  const ui = { open: {}, more: {}, step: {}, unknown: null, unk: null, fine: null, text: {}, err: {}, tab: 'form', formok: {}, late: {}, hot: [], find: null, newAt: '', newId: NEW, newName: '', renaming: '', confirm: '', editing: null, turned: 0, focus: '' };
  const checks = new Map();       // the last answer of ag_compile for a sentence: key -> { token, answer, error, rows }
  let loaded = false, behind = false, readAt = 0, timer = null, running = null, trying = null, tries = 0, reader = null, reading = 0;
  const slots = new Map(), waiting = [];      // what is read of the last 7 days
  const others = () => [set === main ? make : main];
  /** The rule and the pattern on the page: a new rule has no address of its own yet. */
  const rule = () => at.page === 'new' ? ui.newId : at.rule || '', pattern = () => at.page === 'new' ? ui.newAt : at.pattern || '';
  const st = { settings: main, make, ui, get bar() { return set.bar; }, get fw() { return loaded ? main.saved : null; } };

  // ---- reading ----
  async function read() {
    const [vocab, sources, patterns, rules, rulePatterns] = await Promise.all([vocabSQL, sourcesSQL, patternRowsSQL, rulesSQL, rulePatternsSQL].map(f => rows(f(db))));
    const stored = { vocab, sources: sources.map(r => r.kind === 'pattern' && Number(r.version) === 1 && r.shipped !== false ? { ...r, text: laidOut(r.text) } : r), patterns, rules, rulePatterns }; main.load(stored); make.load(stored); readAt = Date.now();
  }
  async function load() {
    try {
      await read(); ui.error = '';
      if (!loaded) {
        loaded = true;
        const kept = s => { try { const t = store && store.getItem(KEPT.get(s)); return t && s.restore(t); } catch { return false; } };
        if (kept(main)) ui.restored = true;
        if (kept(make)) { const r = Object.values(make.changed.rules)[0], first = r && make.fw.ruleList().find(x => x.id === r.row.rule_id).patterns[0]; if (r) { ui.newId = r.row.rule_id; ui.newName = r.row.name; ui.newAt = first ? first.pattern : ''; } else make.discard(); }
        place(at);
      }
      check(); tryIt();
    } catch (e) { if (!loaded) ui.error = 'The settings of the rules could not be read: ' + (e.message || e) + '.'; }
    render();
  }
  /** Another place opens: { page: 'attention' | 'unknown' | 'findings' | 'definition' | 'lineage' | 'new' | 'action', rule, pattern, action }. */
  function place(to) {
    const same = to.page === at.page && to.rule === at.rule && to.pattern === at.pattern && to.action === at.action;
    at = to; set = at.page === 'new' ? make : main;
    if (!same) { Object.assign(ui, { cmd: false, find: null, renaming: '', naming: '', cond: '', edit: '', fact: '', err: {}, unk: null, fine: null, editing: null }); if (main.bar.done) Object.assign(main.bar, { status: '', done: false }); if (at.page !== 'findings' || !ui.just || ui.just.id !== at.rule) ui.just = null; }
    if (!loaded) return;
    if (at.page === 'new' && !make.fw.rules.some(r => r.rule_id === ui.newId)) { ui.newId = NEW; ui.newAt = ''; make.put('rules', { rule_id: NEW, name: '', description: '', enabled: true, shipped: false, note: '' }); }
    if (at.page === 'new' && !ui.newAt && !ui.find) ui.find = { mode: 'pattern', q: '', sel: [] };
    // a pattern opens for reading, unless a change was asked for already: a new rule, or changes that are not saved
    if (ui.editing === null) ui.editing = at.page === 'new' || (at.page === 'definition' && !!at.pattern && unsaved(at.pattern));
    check(); tryIt();
  }
  /** Has a pattern changes that are not saved: its text, its place in the rule, or the names of an action it asks for? */
  function unsaved(name) {
    const { sources, rulePatterns, vocab } = set.changed, asks = new Set(); if (Object.values(sources).some(d => d.row.kind === 'pattern' && d.row.name === name) || Object.values(rulePatterns).some(d => d.row.rule_id === rule() && d.row.pattern === name)) return true;
    try { const f = toForm(set.fw.source(name).text); for (const a of itemsOf(f.patterns[0].steps)) asks.add(a.action); for (const d of f.defines) asks.add(d.item.action); } catch { return false; }
    return Object.values(vocab).some(d => d.row.kind === 'action' && asks.has(d.row.name));
  }
  /** Back to reading, once nothing of this pattern is left to save. */
  function leave() { if (!ui.editing || at.page === 'new' || (at.pattern && unsaved(at.pattern))) return; Object.assign(ui, { editing: false, naming: '', focus: 'out' }); }
  // What a place reads when it is opened: the programs and tools that fit no action; and whether the rows in force are
  // those of the saved sentences (a rebuild that failed). The settings do not wait for it.
  async function enter() {
    if (loaded && Date.now() - readAt > 10000 && !main.bar.busy && !make.bar.busy) await load();
    if (at.page === 'definition' && loaded && !main.bar.busy) {
      try { const was = behind; behind = !rebuilt(main.stored.patterns, await rows(compiledSQL(db)), main.stored.sources); if (behind || was) render(); } catch { /* the page shows the definition all the same */ }
    }
    if (at.page !== 'unknown' && at.page !== 'attention') return;
    try { ui.unknown = { rows: (await rows(unknownSQL(db))).map(r => ({ name: String(r.name), times: Number(r.times), sessions: Number(r.sessions), last: Number(r.last) || 0, tool: r.tool === true || Number(r.tool) === 1 || r.tool === 'true', at: [String(r.last_event || ''), Number(r.last_segment) || 0], ex: '' })) }; }
    catch (e) { ui.unknown = { error: String(e.message || e) }; }
    render(); if (at.page === 'unknown') await examples(ui.unknown.rows || []);
  }

  /** The last command of each unknown program, for the list: by the ids of their calls, 200 at a time. Without it a row has only its name. */
  async function examples(list) {
    const all = list.filter(r => r.at[0]);
    try {
      const P = all.length ? await views() : null;
      for (let i = 0; i < all.length; i += 200) {
        const some = all.slice(i, i + 200), of = new Map((await rows(P.called(some.map(r => [r.last, r.at[0], r.at[1]])))).map(c => [c.event_id, JSON.parse(c.row)]));
        for (const r of some) if (of.has(r.at[0])) r.ex = (r.tool ? lineOf : commandOf)(of.get(r.at[0]), r.at[1]);
        render();
      }
    } catch (e) { console.warn('The commands of the unknown programs could not be read: ' + said(e)); }
  }

  // ---- the check of the sentences ----
  /** A sentence by its key: `pattern:x`. */
  function sentence(key, S = set) {
    const i = key.indexOf(':'), kind = key.slice(0, i), name = key.slice(i + 1), now = S.fw.sources.find(s => s.kind === kind && s.name === name), was = (S.stored.sources || []).find(s => s.kind === kind && s.name === name);
    return now ? { key, kind, name, text: now.text, saved: was ? was.text : '', fresh: !was, enabled: now.enabled } : null;
  }
  const changedKeys = S => Object.values(S.changed.sources).map(d => `${d.row.kind}:${d.row.name}`);
  const defines = S => S.fw.defines().filter(d => d.enabled).map(d => d.text).join('\n');
  const names = S => namesOf(S.fw, VIEW_FACTS);
  const question = (s, S) => checkSQL(s.kind, s.text, defines(S), names(S));
  // what the server does not know: one pattern, and its name
  function ownError(s, S = set) {
    const n = nameIn(s.text);
    if (n !== s.name) return `The name in the text stays: write PATTERN ${s.name}:`;
    let f; try { f = toForm(s.text); } catch { return ''; }
    if (f.patterns.length !== 1) return 'One pattern here: a single PATTERN.';
    const all = names(S), d = f.defines.find(d => all.includes('action:' + d.name) || all.includes('group:' + d.name)); if (d) return `${d.name} is an action or a group already. Choose another name.`;
    return '';
  }
  async function ask(s, S) {
    const token = question(s, S), own = ownError(s, S), id = s.key;
    let answer = null, error = '', broken = false;
    try { answer = JSON.parse((await rows(token))[0].answer); if (!answer.ok) error = lineSaid(answer.error); }
    catch (e) { error = 'The text could not be checked: ' + said(e); broken = true; }
    if (own && (!answer || answer.ok || !/^(Line|At the end)/.test(error) || !nameIn(s.text))) error = own;
    const old = checks.get(id);
    checks.set(id, { token, text: s.text, answer: answer && answer.ok ? answer : null, error, broken, rows: answer && answer.ok ? inOrder(answer.rows) : old && old.rows });
  }
  const stale = (S = set) => [...new Set([...changedKeys(S), ...(pattern() && S === set ? ['pattern:' + pattern()] : [])])].map(k => sentence(k, S)).filter(s => s && (!checks.has(s.key) || checks.get(s.key).token !== question(s, S)));
  async function runChecks(S = set) {
    for (let i = 0; i < 4; i++) {
      const all = stale(S); if (!all.length) return;
      await Promise.all(all.map(s => ask(s, S)));
      if (all.every(s => (checks.get(s.key) || {}).broken)) return;       // no answer from the server: asked again with the next change
    }
  }
  function check() {
    if (timer) clearTimeout(timer);
    if (!loaded || !stale().length) return;
    timer = later(async () => { timer = null; if (running) await running; running = runChecks(); await running; running = null; tryIt(); render(); if (stale().some(s => !(checks.get(s.key) || {}).broken)) check(); }, DEBOUNCE);
  }
  /** Why a sentence cannot be saved, or '' (also while it is checked). */
  const badIn = S => key => { const s = sentence(key, S), c = checks.get(key); return s && c && c.text === s.text && s.enabled ? c.error : ''; };

  /** What the page draws of one pattern (patternview.js). */
  function editor(name) {
    const s = sentence('pattern:' + name); if (!s) return null;
    const c = checks.get(s.key), fresh = c && c.text === s.text, error = fresh ? c.error : '';
    let form = null, defs = [], syntax = ''; try { const f = toForm(s.text); form = f.patterns.length === 1 ? f.patterns[0] : null; defs = f.defines; } catch (e) { syntax = lineSaid(e.message); }
    if (!form && !syntax) syntax = ownError(s);
    const inForce = s.saved ? inOrder(set.saved.rowsOf(s.name)) : [], changed = s.fresh || s.text !== s.saved, savedRows = inForce.length ? inForce : null;
    const rows = error && !s.saved ? null : c && c.rows && changed && !error ? c.rows : !changed ? savedRows : c && c.rows, moved = ui.tab === 'sql' && rows ? changeFor(set, rows) : null;
    // the query of the SQL tab reads the events again that the Match line did, once it has
    const m = moved && slots.get('match'), read = m && m.data && m.subject === name && !(m.busy && !m.quiet) && m.key === keyOf(rows, moved), any = moved && (moved.add.length || moved.remove.length || moved.touched.length);
    return { ...s, tab: ui.tab, form, defines: defs, syntax, comments: hasComments(s.text) && !ui.formok[s.key], error, answer: fresh ? c.answer : null, checking: !fresh, late: !!ui.late[s.key],
      rows, savedRows, stale: !!error && !!s.saved, db, editing: !!ui.editing, dirty: at.page === 'definition' && unsaved(name), again: read ? m.data.again : null, waits: !!any && !read };
  }

  // ---- try a command ----
  // The app's own views read it, with the pattern and the names as they are on the screen. The last question wins.
  const tryToken = () => { const ed = !ui.cmd ? null : at.page === 'definition' || at.page === 'new' ? pattern() && editor(pattern()) : null, cmd = typed('cmd', '').trim(); return !ed || !cmd ? null : { ed, cmd, key: JSON.stringify([cmd, ed.text, Object.values(set.changed.vocab).map(d => [vkey(d.row), d.row.enabled, d.row.gives])]) }; };
  function tryIt() {
    const t = loaded && tryToken();
    if (!t) { ui.try = null; return; }
    if (ui.try && ui.try.key === t.key && !ui.try.wait) return;
    const mine = ++tries; ui.try = { ...(ui.try || {}), key: t.key, busy: true, error: '', wait: false };
    if (trying) clearTimeout(trying);
    trying = later(async () => {
      trying = null; const now = tryToken(); if (mine !== tries || !now) return;
      const got = { key: now.key, cmd: now.cmd, busy: false, error: '' };
      if (now.ed.error || now.ed.syntax) { ui.try = { ...got, wait: true, error: 'The pattern has a mistake. A command can be tried once it is fixed.' }; render(); return; }
      if (!now.ed.answer) { ui.try = { ...ui.try, wait: true }; return; }           // tried again when the pattern is checked
      try {
        const read = events(now.cmd); if (read.error) throw new Error(read.error);
        const change = changeOf(Object.values(set.changed.vocab), r => set.at.vocab.get(vkey(r))), S = set, name = now.ed.name;
        const r = await trial({ db, query: rows, events: read.events, draft: draft(db, now.ed.answer.rows, change) });
        if (mine !== tries) return;
        Object.assign(got, { matched: r.matches.some(m => m.pattern === name && (m.final === true || Number(m.final) === 1)), parts: parts(r, S.fw), steps: now.ed.form ? now.ed.form.steps.length : 1 });
      } catch (e) { if (mine !== tries) return; got.error = 'The command could not be checked: ' + said(e).replace(/\.$/, '') + '.'; }
      ui.try = got; render();
    }, 500);
  }

  // ---- the last 7 days (past.js) ----
  // Each thing the page shows of them has a slot with its question (`key`). A new question waits until typing stops and
  // ends the one before it, so only the last answer is shown; until then the old answer of the same `subject` stays in
  // sight. At most two are read at a time, and Save waits for none of them.
  const views = () => reader || (reader = past({ db, query: rows }).catch(e => { reader = null; throw e; }));
  const turn = () => reading < 2 ? (reading++, Promise.resolve()) : new Promise(go => waiting.push(go)), next = () => { const go = waiting.shift(); if (go) go(); else reading--; };
  function seek(name, ask) {
    const old = slots.get(name);
    if (!ask) { if (old) { old.stop(); slots.delete(name); } return; }
    if (old && old.key === ask.key && !old.again && (old.busy || Date.now() - old.at < KEEP)) return;
    if (old) old.stop();
    const quit = new AbortController(), same = old && old.subject === ask.subject, quiet = same && old.key === ask.key && !old.again;      // read again after a while: nothing is said of it
    let gone = false; const mine = { key: ask.key, subject: ask.subject, data: same ? old.data : null, error: '', busy: true, quiet, at: 0, stop: () => { gone = true; quit.abort(); } };
    slots.set(name, mine);
    later(async () => {
      if (gone) return; await turn();
      try { if (!gone) mine.data = await ask.read(await views(), sql => { if (gone) throw new Error('stopped'); return rows(sql, quit.signal); }); }
      catch (e) { if (!gone) { mine.final = !!e.final; mine.error = said(e); mine.data = null; console.warn('The last 7 days could not be read: ' + mine.error); } }
      finally { next(); }
      if (gone) return; Object.assign(mine, { busy: false, quiet: false, at: Date.now() }); render();
    }, same && !quiet && !old.again ? TYPING : 30);
  }
  /** What a slot has to show: { data, busy, error }, or null while nothing is asked. */
  const seen = name => { const s = slots.get(name); return s ? { data: s.data, busy: s.busy && !s.quiet, error: s.error, final: s.final } : null; };

  // Rows that were saved within the 7 days: the calls before that were read without them
  const lately = S => (S.stored.vocab || []).filter(r => (r.mine === true || Number(r.mine) === 1 || r.mine === 'true') && Number(r.at) > Date.now() - DAYS * 86400000 && r.op && ['action', 'fact'].includes(r.kind)).map(r => ({ ...r, enabled: !(r.enabled === false || r.enabled === 'false' || Number(r.enabled) === 0) }));
  /** The changes of the definitions that these transition rows can feel: those of the actions they ask for, by name, by a
   *  group, or by a condition (`source = fetch`). `any` and `call` stand for every action. */
  function changeFor(S, list) {
    const asked = new Set(), all = list.some(r => ['any', 'call'].includes(r.action)); for (const r of list) { asked.add(r.action); for (const fw of [S.fw, S.saved]) for (const n of fw.groupOf(r.action)) asked.add(n); for (const n of r.needs || []) { const m = /^(?:source|of)\s*!?=\s*(.+)$/.exec(n); if (m) asked.add(m[1]); } }
    const mine = r => { const n = r.kind === 'fact' ? r.needs : r.name; return !n || all || asked.has(n); }, c = changeOf(Object.values(S.changed.vocab), r => S.at.vocab.get(vkey(r)));
    return { add: c.add.filter(mine), remove: c.remove.filter(mine), touched: lately(S).filter(mine) };
  }
  const keyOf = (list, change) => JSON.stringify([list.map(r => [r.pattern, r.from_state, r.to_state, r.final, r.action, r.needs, r.within_s, r.link]), ...['add', 'remove', 'touched'].map(k => change[k].map(r => [vkey(r), r.gives, r.enabled]))]);
  /** The rows a pattern compiles to on the page, or null: not checked yet, or with a mistake. */
  const rowsNow = (name, S = set) => {
    const s = sentence('pattern:' + name, S), was = s && (S.at.sources.get('pattern\u0000' + name) || {}).text; if (!s) return null;
    if (was === s.text) return S.saved.rowsOf(name);
    const c = checks.get(s.key); return c && c.text === s.text && c.answer ? c.answer.rows : null;
  };
  /** The matches themselves: { n, rows: [{ ts, text, who }] }, the newest 200. `again`: the events that were read again for it. */
  const found = async (P, ask, list, change, names) => {
    const again = await P.read(change, list, ask), { n, last } = await P.found(list, again, ask, names); if (!last.length) return { n: 0, rows: [], again };
    const of = new Map((await ask(P.called(last))).map(c => [c.event_id, JSON.parse(c.row)]));
    return { n, again, rows: last.map(([ts, id, seg]) => { const c = of.get(id); return { ts: Number(ts), text: c ? lineOf(c, seg) : 'The call is no longer stored', who: c ? c[0] : '' }; }) };
  };
  const foundIn = (subject, list) => { const change = changeFor(set, list), names = naming(set.fw); return { subject, key: keyOf(list, change), read: (P, ask) => found(P, ask, list, change, names) }; };

  /** What the place needs of the last 7 days. Called before each drawing: a question that is asked already is not asked again. */
  function look() {
    const def = at.page === 'definition' || at.page === 'new', name = pattern(), r = def && set.fw.ruleList().find(x => x.id === rule());
    // Match, on the page of a pattern. While the text is checked, the answer before it stays
    if (def && name && !ui.find && !ui.cmd && r && r.patterns.some(p => p.pattern === name)) { const list = rowsNow(name), ed = editor(name); if (list && list.length) seek('match', foundIn(name, list)); else if (ed && ed.error) seek('match', null); } else seek('match', null);
    // the patterns of a rule, each with its number
    if (at.page === 'definition' && !name && !ui.find && r) {
      const each = r.patterns.map(p => rowsNow(p.pattern)).filter(l => l && l.length), list = each.flat(), change = changeFor(set, list), names = naming(set.fw);
      if (list.length) seek('counts', { subject: r.id, key: keyOf(list, change), read: async (P, ask) => {
        const again = await P.read(change, list, ask), out = {}; for (const own of each) out[own[0].pattern] = await P.count(own, again, ask, names); return out; } });
    } else seek('counts', null);
    // a rule that was just made: what it would have found
    const just = at.page === 'findings' && ui.just && ui.just.id === at.rule && !at.pattern && set.saved.ruleList().find(x => x.id === at.rule);
    if (just) { const list = just.patterns.filter(p => p.severity !== 'off').flatMap(p => set.saved.rowsOf(p.pattern)); if (list.length) seek('just', { subject: just.id, key: just.id, read: (P, ask) => found(P, ask, list, { add: [], remove: [], touched: lately(main) }, naming(main.fw)) }); } else seek('just', null);
    // the search: what the agents ran, and how often the known actions happened
    if (def && ui.find) {
      const q = ui.find.q.trim(), known = q ? set.fw.actions().filter(a => fits(a, q)).map(a => a.name).filter(n => !['call', 'result', 'message'].includes(n)) : [];
      seek('ran', { subject: 'ran', key: JSON.stringify([q, known]), read: async (P, ask) => ({ q, rows: (await ask(P.ran(q, known))).map(x => ({ kind: x.kind, name: String(x.name), times: Number(x.times) })) }) });
      const touched = lately(set), names = set.fw.defines().filter(d => d.enabled).map(d => { try { const i = toForm(d.text).defines[0].item; return { name: d.name, action: i.action, needs: i.where.map(c => condText(c).replace(/\s*(!?=)\s*/, '$1')) }; } catch { return null; } }).filter(Boolean);
      seek('known', { subject: 'known', key: JSON.stringify([touched.map(r => [vkey(r), r.gives, r.enabled]), names]), read: async (P, ask) => Object.fromEntries((await ask(P.known(names, P.actions({ touched })))).map(x => [x.name, Number(x.n)])) });
    } else { seek('ran', null); seek('known', null); }
    seek('effect', set === main ? effectOf() : null);
    seek('fine', ui.fine ? hidden(ui.fine) : null);
  }
  // ---- "This is fine" ----
  /** The patterns of a finding that can leave its target out, each with its new text. A finding is made of every pattern of the
   *  rule that matched the event, so each of them has to, or the same target would be found again. `a`: finding.js aimOf(). */
  const aimed = a => { const r = loaded && main.fw.ruleList().find(x => x.id === a.rule), on = r ? a.patterns.filter(n => r.patterns.some(p => p.pattern === n && p.severity !== 'off')) : [];
    return { rule: r, on, texts: on.map(n => leaveOut(main.fw, n, a.action, a.target, n === a.patterns[0])) }; };
  /** The answers to "This is fine" for a finding: { opts: [{ id, title, says, more }] }, or null when the rule cannot leave it out. */
  function fine(a) {
    const { rule: r, on, texts } = aimed(a); if (!on.length) return null;
    const always = texts.every(Boolean), name = n => main.fw.patternName(n, a.rule), all = on.map(name), c = condShown({ fact: 'target', op: '!=', value: a.target }), short = a.target.length > 120 ? a.target.slice(0, 119) + '…' : a.target;
    const s = seen('fine'), d = s && s.data, num = n => n.toLocaleString('en-US'), mine = !!ui.fine && JSON.stringify(ui.fine) === JSON.stringify(a), was = !mine ? '' : d ? d.was ? `In the last ${DAYS} days it would have hidden ${d.gone ? num(d.gone) : 'none'} of ${num(d.was)}.` : `${all.length > 1 ? 'They' : 'It'} matched nothing in the last ${DAYS} days.` : '';
    const more = mine && !was ? pastSays(s, 'fine').replace(' class="md"', '').replace('md mut', '') : '';
    const opts = [...(always ? [{ id: 'always', title: `${short}, always`, says: `Adds “${c.length > 160 ? c.slice(0, 159) + '…' : c}” to ${all.length > 1 ? all.slice(0, -1).join(', ') + ' and ' + all[all.length - 1] : all[0]}.${was ? ' ' + was : ''}`, more }] : []),
      ...(on.includes(a.patterns[0]) ? [{ id: 'off', title: `Everything ${name(a.patterns[0])} finds`, says: `Sets this pattern to Off in ${a.rule === at.rule ? 'the rule' : r.name}.` }] : [])];
    return opts.length ? { opts } : null;
  }
  /** What leaving the target out would have hidden: of the events these patterns matched, those the rule would no longer find. */
  function hidden(a) {
    const { rule: r, on, texts } = aimed(a); if (!r || !on.length || !texts.every(Boolean)) return null;
    const live = r.patterns.filter(p => p.severity !== 'off').map(p => p.pattern), now = live.map(n => rowsNow(n, main)); if (!now.every(Boolean)) return slots.has('fine') ? { subject: slots.get('fine').subject, key: slots.get('fine').key } : null;
    const before = now.flat(), change = changeFor(main, before), pairs = [...live.map(n => [n, r.id]), ...on.map(n => [n, '*'])];
    return { subject: JSON.stringify(a), key: JSON.stringify([a, keyOf(before, change), texts]), read: async (P, ask) => {
      const left = await Promise.all(texts.map(async t => { const x = JSON.parse((await ask(checkSQL('pattern', t.text, defines(main), names(main))))[0].answer); if (!x.ok) throw new Error(x.error); return [t.pattern, x.rows]; })), by = new Map(left);
      const after = live.flatMap((n, i) => by.get(n) || now[i]), again = await P.read(change, [...before, ...after], ask), out = await P.effect({ rows: before, again, rules: pairs }, { rows: after, again, rules: pairs }, ask, naming(main.fw));
      return { was: out['*'].was, gone: out[r.id].gone };
    } };
  }
  /** "See the change": the target is left out ('always'), or the pattern is Off in the rule ('off'). Nothing is saved: the definition opens with the change. */
  function except(a, how) {
    const { on, texts } = aimed(a), first = a.patterns[0], n = on.includes(first) ? first : on[0]; if (!n) return;
    if (how === 'off') main.severity(a.rule, first, 'off');
    else for (const t of texts.filter(Boolean)) { main.sentence('pattern', t.pattern, { text: t.text }); main.made['pattern ' + t.pattern] = { rule: a.rule, pattern: t.pattern }; say(t.pattern, LEFT_OUT + (a.target.length > 80 ? a.target.slice(0, 79) + '…' : a.target)); hot(t.cond); }
    ui.fine = null; ui.tab = 'form'; ui.cmd = false; changed(); go(`#${a.rule}/pattern/${n}/definition`);
  }

  const fits = (a, q) => [a.label, a.meaning, a.name, ...a.rows.filter(r => r.op).map(r => r.value)].join(' ').toLowerCase().includes(q.toLowerCase());
  /** What the change on the page does to the findings of the rules: each rule before and after it. Null when no rule can find another event by it. */
  function effectOf() {
    if (!main.dirty) return null;
    const side = (fw, rowsAt) => Object.fromEntries(fw.ruleList().filter(r => r.enabled).map(r => [r.id, r.patterns.filter(p => p.severity !== 'off').map(p => ({ pattern: p.pattern, rows: rowsAt(p.pattern) }))]));
    const before = side(main.saved, n => main.saved.rowsOf(n)), after = side(main.fw, n => rowsNow(n, main)), ids = [];
    for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const a = before[id] || [], b = after[id] || [], change = changeFor(main, [...a, ...b].flatMap(p => p.rows || []));
      if (b.some(p => !p.rows)) return slots.has('effect') ? { subject: 'effect', key: slots.get('effect').key } : null;      // a text is still checked, or has a mistake
      const set1 = l => JSON.stringify(l.map(p => keyOf(p.rows, { add: [], remove: [], touched: [] }).replaceAll(JSON.stringify(p.pattern), '""')).sort()); if (set1(a) !== set1(b) || change.add.length || change.remove.length) ids.push(id);
    }
    if (!ids.length) return null;
    const make1 = sides => { const pats = new Map(), rules = []; for (const id of ids) for (const p of sides[id] || []) { pats.set(p.pattern, p.rows); rules.push([p.pattern, id]); } return { rows: [...pats.values()].flat(), rules }; };
    const a = make1(before), b = make1(after), change = changeFor(main, [...a.rows, ...b.rows]), names = naming(main.fw);
    return { subject: 'effect', key: JSON.stringify([keyOf(a.rows, change), keyOf(b.rows, change), a.rules, b.rules]), read: async (P, ask) => {
      return { ids, by: await P.effect({ ...a, again: await P.read(change, a.rows, ask, { saved: true }) }, { ...b, again: await P.read(change, b.rows, ask) }, ask, names) };
    } };
  }
  /** The effect as the bar says it. `here`: the rule on the page; `there`: the other rules that use what changed. */
  function effectSaid(here, there) {
    const s = seen('effect'); if (!s) return '';
    if (s.busy) return `Checking the last ${DAYS} days…`;
    if (s.error || !s.data) return '';
    const sum = l => l.reduce((n, id) => { const x = s.data.by[id] || { added: 0, gone: 0 }; return { added: n.added + x.added, gone: n.gone + x.gone }; }, { added: 0, gone: 0 }), num = n => n ? n.toLocaleString('en-US') : 'none', f = n => n ? `${num(n)} finding${n === 1 ? '' : 's'}` : 'no findings';
    const others = [...new Set([...there, ...s.data.ids])].filter(id => id !== here), a = sum(here ? [here] : []), b = sum(others), all = sum([here, ...others]), only = s.data.ids.length === 1 && s.data.ids[0] === here && !others.length;
    const start = `In the last ${DAYS} days it would have `, verb = { added: 'added', gone: 'taken away' }, ways = ['added', 'gone'].filter(k => all[k]);
    if (!ways.length) return start + 'added no findings.';
    if (!here) return start + ways.map(k => `${verb[k]} ${f(all[k])}`).join(' and ') + '.';
    return start + ways.map(k => `${verb[k]} ${f(a[k])}${only || !others.length ? '' : ` here and ${num(b[k])} there`}`).join(', and ') + '.';
  }

  // ---- after a change ----
  function keep() { if (!store) return; for (const S of [main, make]) try { if (S === main ? S.dirty : newDirty()) store.setItem(KEPT.get(S), S.dump()); else store.removeItem(KEPT.get(S)); } catch { /* full or blocked: the browser still asks before the page is left */ } }
  const newDirty = () => { const r = make.changed.rules[ui.newId]; return !!r && (!!ui.newName || make.fw.ruleList().some(x => x.id === ui.newId && x.patterns.length)); };
  function changed() { Object.assign(set.bar, { error: '', status: '', done: false }); if (set === main) ui.restored = false; keep(); check(); tryIt(); }
  const err = (act, id, text) => { ui.err = text ? { ...ui.err, [`${act}|${id}`]: text } : Object.fromEntries(Object.entries(ui.err).filter(([k]) => k !== `${act}|${id}`)); return !!text; };
  const typed = (act, id) => String(ui.text[`${act}|${id}`] ?? '');
  const clear = (...keys) => { for (const k of keys) delete ui.text[k]; };
  // Where a thing was changed: "Only in this rule" keeps it there. Changed in two rules, or in its full definition, it has no one place
  const from = (key, where) => { const was = set.made[key]; set.made[key] = !where || (was && was.rule !== where.rule) ? { rule: '' } : where; };
  const say = (name, phrase) => { (set.says[name] || (set.says[name] = [])).push(phrase); };
  const hot = (...texts) => { ui.hot = [...ui.hot, ...texts]; };

  function setText(key, text) { const s = sentence(key); if (!s) return; set.sentence(s.kind, s.name, { text }); from('pattern ' + s.name, { rule: rule(), pattern: s.name }); changed(); }
  // a change made in the form is written into the text; back to the form of the saved text is back to that text
  function setForm(name, form) {
    const s = sentence('pattern:' + name), text = fileText({ defines: toForm(s.text).defines, patterns: [form] }), same = t => { try { return JSON.stringify(toForm(t)) === JSON.stringify(toForm(text)); } catch { return false; } };
    setText(s.key, s.saved && same(s.saved) ? s.saved : text); set.tidy();
  }
  const partSaid = p => p.kind === 'sequence' ? 'the steps' : p.kind === 'all' ? 'the group' : set.fw.nameOf(p.action);
  /** One change in the form: `pattern|op|path|value`. */
  function form(id, value) {
    const [name, op, path, given] = id.split('|'), ed = editor(name);
    if (!ed || !ed.form || ed.comments) return;
    let v = given ?? value;
    if (op === 'within' || op === 'timeswithin') {
      if (given === undefined) { v = timeOf(value); ui.err = v === null ? { ...ui.err, [id]: 'A number of minutes' } : Object.fromEntries(Object.entries(ui.err).filter(([k]) => k !== id)); if (v === null) return; }
      clear('form|' + id);
    }
    if (op === 'nocondition') v = Number(v);
    const was = op === 'step' && !path ? null : partAt(ed.form, path);
    // a target that was left out here and is let in again: neither is said
    const back = op === 'nocondition' ? LEFT_OUT + was.where[v].value : '', said1 = set.says[name] || [];
    if (back && isOut(was.where[v]) && said1.includes(back)) set.says[name] = said1.filter(x => x !== back); else say(name, { within: 'time changed', timeswithin: 'time changed', times: v > 1 ? `${partSaid(was)} ${v} times` : 'once', label: v ? `a step is named ${v}` : 'a name of a step removed', condition: op === 'condition' && `only where ${condText(v)}`,
      nocondition: op === 'nocondition' && `“${condText(was.where[v])}” removed`, remove: op === 'remove' && `${partSaid(was)} removed`, action: v === '(steps)' ? 'steps in order' : v === '(all)' ? 'all, in any order' : 'changed' }[op] || 'changed');
    if (op === 'condition') hot(condText(v));
    ui.naming = '';
    if (op === 'remove' || op === 'action') ui.step = { ...ui.step, [name]: '' };
    setForm(name, edit(ed.form, op, path, v ?? ''));
  }
  const isOut = c => c.fact === 'target' && c.op === '!=';
  const split = id => { const i = id.indexOf('|'); return [id.slice(0, i), id.slice(i + 1)]; };

  // ---- what to detect: the search of New rule, Add a pattern, and the steps of a pattern ----
  /** The action or the group that was chosen goes where the search was opened from. */
  function choose(action, says = set.fw.nameOf(action)) {
    const f = ui.find; if (!f) return;
    if (f.mode === 'pattern') return openNew(set.newPattern(rule(), action, 'warning', others()));
    const ed = editor(f.pattern); if (!ed || !ed.form) return;
    say(f.pattern, `${{ or: 'also', swap: 'now', step: 'then', item: 'also' }[f.mode]} ${says}`);
    ui.find = null; ui.step = { ...ui.step, [f.pattern]: '' }; setForm(f.pattern, edit(ed.form, f.mode, f.path, action));
  }
  function openNew(name) {
    ui.find = null; ui.step = { ...ui.step, [name]: '' }; if (ui.tab === 'sql') ui.tab = 'form'; changed();
    if (at.page === 'new') { ui.newAt = name; check(); } else go(`#${at.rule}/pattern/${name}/definition`);
  }
  // what is typed is a file when it looks like one, else a command
  const guess = t => /^[~./]|\.[a-z]{2,5}$/i.test(t) && !/\s/.test(t) ? 'reads|path' : 'line|command';
  const nameRow = (kind, value, gives = '') => { const [part, op] = kind.split('|'); return { part, op, value: part === 'program' ? value.toLowerCase() : value, gives }; };
  /** Names that no known action has: one action of this rule holds them all. */
  function detect(alone = false) {
    const f = ui.find, q = f.q.trim(), list = [...f.sel, ...(q && alone ? [{ kind: f.kind || guess(q), value: q }] : [])]; if (!list.length) return;
    const all = list.map(x => nameRow(x.kind, x.value)), bad = all.map(r => valueError({ kind: 'action', ...r })).find(Boolean); if (err('find', '', bad)) return;
    const said = all.map(r => r.value).join(', ');
    if (f.mode === 'or') {      // beside an action of this rule: one more name of that action
      const ed = editor(f.pattern), step = ed && ed.form && partAt(ed.form, f.path.split('.').slice(0, -1).join('.')), mate = step && step.alts.filter(a => plainAct(a) && set.fw.actions().some(x => !x.shipped && x.name === a.action) && set.fw.uses(a.action).every(r => r.id === rule())).pop();
      if (mate) { set.addNames(mate.action, all); hot(...all.map(r => r.value)); ui.find = null; changed(); return; }
    }
    if (at.page !== 'new') hot(...all.map(r => r.value)); choose(set.newAction(all, others()), said);
  }
  /** A pattern of another rule, or of none, in this rule too. */
  function take(name) { set.severity(rule(), name, (set.fw.rulePatterns.find(r => r.pattern === name && r.severity !== 'off') || { severity: 'warning' }).severity); openNew(name); }

  /** A name added to the action of an open step. */
  function addName(id) {
    const [name, path] = split(id), ed = editor(name), part = ed && ed.form && partAt(ed.form, path); if (!part) return;
    const a = set.fw.actions().find(x => x.name === part.action), v = typed('name', id).trim(), kind = ui.text['namekind|' + id] || (set.fw.looksFor(part.action)[0] || { id: 'reads|path' }).id, gives = ui.text['namegives|' + id] || '';
    const row = nameRow(kind, v, gives), own = !a.shipped;
    if (err('name', id, valueError({ kind: 'action', ...row }) || (set.fw.vocab.some(r => r.kind === 'action' && r.name === a.name && r.part === row.part && r.op === row.op && r.value === row.value) ? 'It is there already.' : ''))) return;
    if (at.page === 'new' && (!own || set.fw.uses(a.name).some(r => r.id !== rule()))) {
      // a new rule leaves what others use alone: the name is an action of its own beside it
      if (!own && path.split('.').pop()[0] === 'i') { err('name', id, 'Inside “All, in any order” a name can only be added to an action of this rule.'); return; }
      if (own) { set.addNames(a.name, [row]); from(a.name, { rule: rule(), pattern: name, path }); relocate(set.split(rule(), others())); }
      else { const up = partAt(ed.form, path.split('.').slice(0, -1).join('.')), mate = up.alts.find(x => plainAct(x) && set.fw.actions().some(y => !y.shipped && y.name === x.action) && set.fw.uses(x.action).every(r => r.id === rule()));
        if (mate) set.addNames(mate.action, [row]); else setForm(name, edit(ed.form, 'or', path, set.newAction([row], others()))); }
    } else { set.addNames(a.name, [row]); from(a.name, { rule: rule(), pattern: name, path }); }
    clear('name|' + id); hot(v); changed();
  }
  function relocate(moved) {
    for (const [was, now] of Object.entries(moved)) { ui.step[now] = ui.step[was] ?? ''; for (const k of Object.keys(ui.text)) if (k.includes('|' + was + '|')) { ui.text[k.replace('|' + was + '|', `|${now}|`)] = ui.text[k]; delete ui.text[k]; } }
    const to = moved[pattern()]; if (!to) return; if (at.page === 'new') ui.newAt = to; else go(`#${at.rule}/pattern/${to}/${at.page}`);
  }

  // ---- adding and changing definitions ----
  // a change made in the full definition of an action has no one rule it was made in
  const full = name => { if (name) from(name, null); changed(); };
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
    set.vocab(row); clear(`addval|${id}`, `addmore|${id}`); full(row.kind === 'action' ? row.name : 'install');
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
    set.off(old); set.vocab(row); ui.fact = ''; clear(...['name', 'part', 'arg', 'op', 'value', 'takes', 'word'].map(f => `fact${f}|${id}`)); full(needs);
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
    set.vocab({ kind: 'action', name, part: 'group', op: '', value: v }); clear(`group|${name}`); full(name);
  }
  function setTarget(name, value) {
    const old = set.fw.vocab.filter(r => r.kind === 'action' && r.name === name && r.part === 'target');
    if (old.length === 1 && old[0].value === value) return;
    set.off(old); if (value) set.vocab({ kind: 'action', name, part: 'target', op: '', value }); full(name);
  }
  const ruleNameError = (name, id) => !name ? 'Give the rule a name.' : name.length > 60 ? 'A name has at most 60 characters.' : CONTROL.test(name) ? 'A name holds no tab and no line break.' : main.fw.ruleList().some(r => r.live && r.id !== id && r.name.trim().toLowerCase() === name.toLowerCase()) ? `There is a rule ${name} already. Choose another name.` : '';
  const aboutError = text => text.length > 400 ? 'A description has at most 400 characters.' : CONTROL.test(text) ? 'A description holds no tab and no line break.' : '';
  // ---- Not recognised: what an unknown program does ----
  const unknownRow = name => ((ui.unknown || {}).rows || []).find(r => r.name === name);
  function sayWhat(name) { const r = unknownRow(name); if (!r) return; const g = guessOf(r.name, r.ex, r.tool); ui.err = {}; clear('unkname|' + name); ui.unk = { of: name, name: g.name, act: g.act, edit: false }; }
  /** The name as it is typed: the program, with the first words of its command. */
  function unkName(id) {
    const v = typed('unkname', id).trim().replace(/\s+/g, ' '), kind = /\s/.test(v) ? 'line|command' : 'program|is';
    if (!ui.unk || !ui.unk.edit || ui.text['unkname|' + id] === undefined) { if (ui.unk) ui.unk = { ...ui.unk, edit: false }; return true; }
    if (err('unkname', id, v.split(' ')[0].toLowerCase() !== id.toLowerCase() ? `Start with ${id}.` : valueError({ kind: 'action', ...nameRow(kind, v) }))) return false;
    ui.unk = { ...ui.unk, name: v, edit: false }; clear('unkname|' + id); return true;
  }
  const unkRow = id => { const r = unknownRow(id), n = ui.unk.name; return nameRow(r && r.tool ? 'tool|is' : /\s/.test(n) ? 'line|command' : 'program|is', n); };
  /** Added to an action, for every rule that uses it, or to the list Known. */
  function unkAdd(id) {
    if (!ui.unk || !ui.unk.act || !unkName(id)) return; const to = ui.unk.act;
    if (to === KNOWN) set.vocab({ kind: 'action', name: 'call', part: 'known', op: '', value: id }); else set.addNames(to, [unkRow(id)]);
    ui.unk = null; full(to === KNOWN ? '' : to);
  }
  /** "Make a rule for it": New rule with the name filled in, as an action of its own. A new rule that is being made gets it as one more pattern. */
  function unkRule(id) {
    if (!ui.unk || !unkName(id)) return; const row = unkRow(id);
    if (!make.fw.rules.some(r => r.rule_id === ui.newId)) { ui.newId = NEW; ui.newName = ''; make.put('rules', { rule_id: NEW, name: '', description: '', enabled: true, shipped: false, note: '' }); }
    const name = make.newPattern(ui.newId, make.newAction([row], [main]), 'warning', [main]);
    ui.unk = null; ui.newAt = name; if (ui.tab === 'sql') ui.tab = 'form'; Object.assign(make.bar, { error: '', status: '', done: false }); go('#new'); keep(); check();
  }

  // ---- rules ----
  function takeOut(name) {
    const inNew = at.page === 'new'; set.takeOut(rule(), name); changed();
    if (!inNew) { if (at.pattern === name) go(`#${at.rule}/definition`); return; }
    const left = make.fw.ruleList().find(r => r.id === ui.newId).patterns; ui.newAt = left.length ? left[left.length - 1].pattern : ''; ui.find = left.length ? null : { mode: 'pattern', q: '', sel: [] };
  }
  function cancelNew() { make.discard(); Object.assign(make.bar, { error: '', status: '', done: false }); Object.assign(ui, { newId: NEW, newAt: '', newName: '', find: null, hot: [] }); clear('newname|'); keep(); }
  /** The new rule is stored under an id made from its name, with its actions and its patterns, and nothing else. */
  async function create() {
    if (make.bar.busy || main.bar.busy) return;
    const r = make.fw.ruleList().find(x => x.id === ui.newId); if (!r || !r.patterns.length) return;
    const name = ui.newName.trim() || r.patterns[0].label; if (err('newname', '', ruleNameError(name.slice(0, 60)))) return render();
    relocate(make.split(ui.newId, [main]));
    // no description is stored: until the user writes one, the rule is said by the sentences of its patterns, and follows them
    if (ui.newId === NEW) {
      const list = make.fw.rulePatterns.filter(p => p.rule_id === NEW && (p.severity !== 'off' || p.label)).map(p => ({ ...p })); make.forget(NEW, false);
      ui.newId = make.newRule(name.slice(0, 60), '', main.fw.rules); for (const p of list) make.put('rulePatterns', { rule_id: ui.newId, pattern: p.pattern, severity: p.severity, label: p.label });
    } else make.rule(ui.newId, { name: name.slice(0, 60) });
    if (!(await save(false, make)) || Object.keys(make.changed.rules).length || Object.keys(make.changed.rulePatterns).length) return;
    const id = ui.newId, note = make.bar.error; cancelNew(); ui.just = { id, at: Date.now() };
    if (note) main.bar.error = note;
    go(`#${id}/findings`); render();
  }
  /** "Only in this rule": what other rules use goes back to how it was, and this rule gets its own. */
  async function onlyHere() {
    const w = main.wide(), r = w[0] && w[0].from && w[0].from.rule; if (!r || !w.every(x => x.from && x.from.rule === r && main.canSplit(x))) return;
    const seen = new Set(main.fw.actions().map(a => a.name)); relocate(main.split(r, [make]));
    const p = pattern(), f = p && main.fw.form(p), own = f && f.steps.flatMap((s, i) => s.alts.map((a, j) => [a.action, `s${i}.a${j}`])).find(([a]) => a && !seen.has(a));
    if (own) ui.step = { ...ui.step, [p]: own[1] };      // the action this rule has now stands open
    keep(); return save();
  }

  // ---- what each button does ----
  function click(b) {
    const { fw: act, id = '' } = b.dataset;
    const [first, rest] = split(id);
    switch (act) {
      case 'open': ui.open = { ...ui.open, [id]: !ui.open[id] }; break;
      case 'more': ui.more = { ...ui.more, [id]: !ui.more[id] }; break;
      case 'edtab': ui.tab = id; break;
      case 'edit': ui.editing = true; ui.turned++; ui.focus = 'in'; break;
      case 'editdone': leave(); break;
      // the form of a pattern
      case 'step': ui.step = { ...ui.step, [first]: rest }; ui.naming = ''; ui.err = {}; break;
      case 'theirs': delete ui.late[id]; setText(id, sentence(id).saved); break;
      case 'formok': ui.formok = { ...ui.formok, [id]: true }; break;
      case 'form': form(id); break;
      case 'naming': ui.naming = ui.naming === id ? '' : id; break;
      case 'nameit': { const v = typed('naming', id).trim(); if (err('naming', id, NAME.test(v) ? '' : 'One word in small letters: first')) break; clear('naming|' + id); form(`${first}|label|${rest}|${v}`); break; }
      case 'condadd': { const ed = editor(first);
        try { const c = condition(ui.text['condfact|' + id] || b.dataset.fact || '', ui.text['condop|' + id] || '=', typed('condvalue', id), earlier(ed.form, rest)); clear('condvalue|' + id); err('cond', id, ''); form(`${first}|condition|${rest}`, c); } catch (e) { err('cond', id, e.message); } break; }
      case 'addname': addName(id); break;
      case 'dropname': { const all = set.fw.rowsAt(rest), a = all[0] && all[0].name; if (!a) break;
        set.off(all); from(a, { rule: rule(), pattern: pattern() }); if (at.page === 'new' && set.fw.uses(a).some(r => r.id !== rule())) relocate(set.split(rule(), others())); changed(); break; }
      // the search
      case 'find': { const [mode, path = ''] = id.split('|'); ui.find = { mode, path, pattern: mode === 'pattern' ? '' : pattern(), q: '', sel: [] }; ui.err = {}; break; }
      case 'nofind': ui.find = null; break;
      case 'say': ui.find = { ...ui.find, q: id, kind: '' }; break;
      case 'choose': choose(id); break;
      case 'take': take(id); break;
      case 'another': { const f = ui.find, q = f.q.trim(); if (!q) break; const kind = f.kind || guess(q); if (err('find', '', valueError({ kind: 'action', ...nameRow(kind, q) }) || (f.sel.some(x => x.kind === kind && x.value === q) ? 'It is there already.' : ''))) break; ui.find = { ...f, q: '', kind: '', sel: [...f.sel, { kind, value: q }] }; ui.goto = 'find'; break; }
      case 'pick': { const [kind, value] = [id.slice(0, id.indexOf(' ')), id.slice(id.indexOf(' ') + 1)], sel = ui.find.sel, on = sel.some(x => x.kind === kind && x.value === value); err('find', '', '');
        ui.find = { ...ui.find, sel: on ? sel.filter(x => !(x.kind === kind && x.value === value)) : [...sel, { kind, value, times: ((((seen('ran') || {}).data || {}).rows || []).find(x => x.name === value && kind.startsWith(x.kind)) || {}).times }] }; break; }
      // Match: the last 7 days, or one command
      case 'trycmd': ui.cmd = true; tryIt(); ui.goto = 'match'; break;
      case 'showpast': ui.cmd = false; tryIt(); break;
      case 'again': { const s = slots.get(id); if (s) s.again = true; break; }
      case 'detect': detect(id === 'typed'); break;
      // definitions
      case 'offval': { const all = set.fw.rowsAt(id); set.off(all); full(all[0] && set.fw.home(all[0])); break; }
      case 'onval': { const all = set.fw.rowsAt(id); for (const r of all) set.vocab(r, true); full(all[0] && all[0].kind === 'action' ? all[0].name : ''); break; }
      case 'offcond': { const all = set.fw.rowsAt(id); set.dropCondition(all); full(all[0] && all[0].name); break; }
      case 'cond': ui.cond = ui.cond === id ? '' : id; ui.err = {}; break;
      case 'addneeds': try { const n = needsOf(typed('needs', id)), all = set.fw.rowsAt(b.dataset.rows || ''); set.addCondition(all, n); clear('needs|' + id); ui.cond = ''; err('needs', id, ''); full(all[0] && all[0].name); } catch (e) { err('needs', id, e.message); } break;
      case 'editval': ui.edit = id; ui.err = {}; break;
      case 'saveval': { const all = set.fw.rowsAt(id), v = ui.text['editval|' + id] ?? (all[0] || {}).value, e = !all.length ? '' : valueError({ ...all[0], value: v });
        if (err('editval', id, e)) break; if (all.length && v !== all[0].value) { set.replace(all, ['matches', 'finds'].includes(all[0].op) ? v : v.trim()); full(set.fw.home(all[0])); } clear('editval|' + id); ui.edit = ''; break; }
      case 'addval': addValue(id); break;
      case 'addknown': { const v = typed('known', id).trim(), e = valueError({ value: v }) || (/\s/.test(v) ? 'A program or a tool is one word.' : set.fw.known().includes(v) ? 'It is there already.' : ''); if (err('known', id, e)) break; set.vocab({ kind: 'action', name: 'call', part: 'known', op: '', value: v }); clear('known|' + id); changed(); break; }
      case 'addnot': try { const v = needsOf(typed('not', id)), name = nameOf(id); set.vocab({ kind: 'action', name, part: 'not', op: '', value: v }); clear('not|' + id); ui.cond = ''; err('not', id, ''); full(name); } catch (e) { err('not', id, e.message); } break;
      case 'addgroup': addGroup(id); break;
      case 'fact': openFact(id); break;
      case 'addfact': addFact(id); break;
      case 'dropaction': { const by = usedBy(set.fw, [id]).map(p => set.fw.patternName(p)); if (err('label', id, by.length ? `${by.join(', ')} ${by.length > 1 ? 'use' : 'uses'} it: change ${by.length > 1 ? 'them' : 'it'} first.` : '')) break; set.dropAction(id); full(id); break; }
      case 'say1': sayWhat(id); break;
      case 'unsay': ui.unk = null; break;
      case 'unkedit': ui.unk = { ...ui.unk, edit: true }; ui.goto = 'say'; break;
      case 'unkok': unkName(id); break;
      case 'unkadd': unkAdd(id); break;
      case 'unkrule': unkRule(id); break;
      case 'unadd': for (const [key, d] of Object.entries(set.changed.vocab)) if (d.row.enabled && (d.row.value === id || d.row.op === 'command' && d.row.value.split(' ')[0] === id)) delete set.changed.vocab[key]; set.touch(); changed(); break;
      // the menus of a rule and a pattern
      case 'rename': ui.renaming = ui.renaming ? '' : id || rule(); ui.err = {}; ui.goto = ui.renaming ? 'rename' : ''; break;
      case 'renamed': ui.renaming = ''; break;      // the box said its text when it was left
      case 'offrule': set.rule(id, { enabled: false }); changed(); break;
      case 'onrule': set.rule(id, { enabled: true }); changed(); break;
      case 'droprule': { const fresh = !set.at.rules.has(id); set.rule(id, { enabled: false }); changed(); if (fresh) go('#attention'); break; }
      case 'copyrule': { const r = set.fw.ruleList().find(x => x.id === id); let n = 1, name; do name = `${r.name.slice(0, 52)} copy${n > 1 ? ' ' + n : ''}`; while (ruleNameError(name) && n++ < 99); const to = set.copyRule(id, name); changed(); go(`#${to}/definition`); break; }
      case 'takeout': takeOut(id); break;
      case 'newat': ui.newAt = id; ui.find = null; ui.renaming = ''; check(); tryIt(); break;
      case 'cancelnew': cancelNew(); go(ui.before || '#attention'); break;
      case 'create': return create();
      // the bar
      case 'discard': set.discard(); Object.assign(ui, { text: Object.fromEntries(Object.entries(ui.text).filter(([k]) => k === 'cmd|')), err: {}, late: {}, formok: {}, hot: [], cond: '', edit: '', fact: '', naming: '', renaming: '', find: null }); changed(); leave();
        if (at.pattern && !set.fw.ruleList().some(r => r.id === at.rule && r.patterns.some(p => p.pattern === at.pattern))) go(`#${at.rule}/definition`); else if (at.rule && !set.fw.ruleList().some(r => r.id === at.rule && r.live)) go('#attention'); break;
      case 'save': return save();
      case 'onlyhere': return onlyHere();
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
    if (act === 'find') { ui.find = { ...ui.find, q: el.value, kind: '' }; err('find', '', ''); render(); }
    if (act === 'cmd') { tryIt(); render(); }
    if (act === 'newname') { ui.newName = el.value; make.rule(ui.newId, { name: el.value.trim() }); err('newname', '', ''); keep(); }
  }
  /** What is chosen in a list, or typed when its box is left. */
  function change(el) {
    const { fwin: act, id = '' } = el.dataset, v = el.value, [first, pat] = split(id);
    ui.text[`${act}|${id}`] = v;
    switch (act) {
      case 'form': form(id, v); break;
      case 'severity': clear(`${act}|${id}`); set.severity(first, pat, v); changed(); break;
      case 'patname': { const t = v.trim(), was = set.fw.patternName(pat, first); if (err('patname', id, t.length > 60 ? 'A name has at most 60 characters.' : CONTROL.test(t) ? 'A name holds no tab and no line break.' : '')) break; clear(`${act}|${id}`); if (t !== was) set.rename(first, pat, t); ui.renaming = ''; changed(); break; }
      case 'rulename': if (err('rulename', id, ruleNameError(v.trim(), id))) break; clear(`${act}|${id}`); set.rule(id, { name: v.trim() }); changed(); break;
      case 'ruleabout': if (err('ruleabout', id, aboutError(v.trim()))) break; clear(`${act}|${id}`); set.rule(id, { description: v.trim() }); changed(); break;
      case 'target': if (v === 'arg:') break; clear(`${act}|${id}`, `targetarg|${id}`); err('targetarg', id, ''); setTarget(id, v); break;
      case 'targetarg': if (err('targetarg', id, /^[\w-]{1,60}$/.test(v.trim()) ? '' : 'Name the argument: letters, digits, _ and -')) break; clear(`target|${id}`, `${act}|${id}`); setTarget(id, 'arg:' + v.trim()); break;
      case 'label': case 'meaning': { const a = set.fw.actions().find(x => x.name === id), t = v.trim(); if (err('label', id, t.length > 200 || CONTROL.test(t) ? 'At most 200 characters, with no tab or line break.' : '')) break;
        clear(`${act}|${id}`); set.labelAction(id, act === 'label' ? t : a.named ? a.label : '', act === 'meaning' ? t : a.meaning); changed(); break; }
      case 'unkact': clear(`${act}|${id}`); if (ui.unk) ui.unk = { ...ui.unk, act: v }; break;
      case 'findkind': clear(`${act}|${id}`); ui.find = { ...ui.find, kind: v }; break;
      case 'addkind': case 'factpart': case 'factop': case 'facttakes': case 'addrun': case 'condop': case 'condfact': case 'namekind': case 'namegives': break;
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
      await until(async () => { const [now, compiled] = await Promise.all([rows(patternRowsSQL(db)), rows(compiledSQL(db))]); return (ok = rebuilt(now, compiled, main.stored.sources)); }, 5);
      if (ok) return true;
    }
    return false;
  }
  async function save(only = false, S = set) {
    const bar = S.bar, bad = badIn(S), turned = ui.turned;
    if (main.bar.busy || make.bar.busy) return false;
    Object.assign(bar, { busy: true, error: '', status: 'Saving…', done: false }); ui.restored = false; render();
    const done = [], fail = []; let written = [], needs = only || behind, stop = '', late = false;
    try {
      if (!only) { if (timer) { clearTimeout(timer); timer = null; } if (running) await running; await runChecks(S); }
      const cannot = changedKeys(S).filter(k => (checks.get(k) || {}).broken); if (cannot.length) throw new Error(checks.get(cannot[0]).error);
      const all = only ? {} : S.ready(bad);
      if (!only && !needs && !Object.values(all).some(l => l.length)) throw new Error('the changes have an error');
      for (const k of ['vocab', 'sources', 'rules', 'rulePatterns']) {
        const list = all[k] || [];
        if (list.length) {
          try { await rows(PARTS[k][1](db, list)); } catch (e) { fail.push(k); stop = said(e); if (isLate(e)) { stop = stop.replace(/: load (it|them) again$/, ''); late = true; await meanwhile(S); } break; }
          // the write is there once it can be read; only then does the next part build on it
          const readable = await until(async () => { await read(); return list.every(d => { const s = S.at[k].get(idOf(k, d.row)); return s && S.settled(k, idOf(k, d.row), d.row); }); });
          for (const d of list) { const key = idOf(k, d.row), left = S.changed[k][key], s = S.at[k].get(key); if (left && s) left.base = Number(k === 'sources' ? s.version : s.at) || 0; }
          if (!readable) { fail.push(k); stop = 'the server took it, but it cannot be read back yet: save again in a moment'; break; }
          done.push(k); if (k === 'vocab') written = list.map(d => d.row);
          if (k === 'sources') { needs = true; ui.late = {}; }
        }
        if (k === 'sources' && needs) {
          bar.status = 'Putting the patterns in force…'; render();
          try { behind = !(await rebuild()); } catch (e) { behind = true; stop = said(e); }
          await read();
          if (behind) { fail.push('rebuild'); stop = stop || 'their rows are not written yet'; break; }
          done.push('rebuild');
        }
      }
    } catch (e) { fail.push(''); stop = stop || said(e); }
    keep(); check(); 
    const what = done.filter(k => PARTS[k]).map(k => PARTS[k][0]), list = l => l.length > 1 ? l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1] : l[0];
    if (fail.length) {
      const at = fail[0], first = at === 'rebuild' ? 'The patterns are saved, but the rules still run their old version' : at ? `Not saved: ${PARTS[at][0]}` : 'Not saved';
      bar.error = `${first}, because ${stop.replace(/\.$/, '')}.${what.length && at !== 'rebuild' ? ` Saved before that: ${list(what)}.` : ''}${at === 'rebuild' ? ' Try again below.' : late ? ' Their version is read now, and your changes are kept over it: Save writes yours, Discard keeps theirs.' : ' Your changes are kept here.'}`;
    }
    // a definition is in use once the roll-up the running views read holds it (a task writes it every 5 seconds)
    if (written.length) {
      bar.status = 'Saved. Waiting until the running rules read it…'; render();
      const after = Math.max(...written.map(r => Number((S.at.vocab.get(idOf('vocab', r)) || {}).at) || 0));
      let ok = false; try { ok = await until(async () => inRollup((await rows(rollupSQL(db)))[0], written, after), 30, 1000); } catch (e) { stop = said(e); }
      if (!ok) { bar.error = [bar.error, 'The definitions are saved, but the running rules do not read them yet: the roll-up (task_vocab_current) does not hold them after 30 seconds.'].filter(Boolean).join(' '); bar.status = ''; }
      else bar.status = 'Saved and in use.';
    } else bar.status = done.length ? 'Saved and in use.' : '';
    if (fail.length && done.length && bar.status) bar.status = `${list(what.length ? what : ['the patterns'])} saved and in use.`.replace(/^t/, 'T');
    bar.done = !bar.error && !!done.length; bar.busy = false; if (!S.dirty) ui.hot = []; if (!fail.length && ui.turned === turned) leave(); render(); return !fail.length;
  }
  // someone else saved first: their rows are read, and the changes of this page stay over them until Save or Discard
  async function meanwhile(S) {
    await read();
    for (const [k, theirs] of S.conflicts()) if (k === 'sources' && theirs) ui.late[`${theirs.kind}:${theirs.name}`] = true;
    S.rebase();
  }

  /** The bar: what changes, whom it reaches, and which buttons save it. */
  const drawBar = () => {
    const S = set, bar = S.bar, bad = badIn(S), onNew = S === make, changes = loaded && !onNew ? S.changes(bad, at.rule) : [], can = changes.length && Object.values(S.ready(bad)).some(l => l.length);
    const status = bar.status || (!onNew && ui.restored && changes.length ? 'These changes were not saved when the page was left. They are kept until you save or discard them.' : '');
    if (!(changes.length || bar.error || status || (behind && !onNew) || bar.busy)) return null;
    const wide = changes.length ? S.wide() : [], one = wide.length && wide[0].from ? wide[0].from.rule : '', names = l => l.length > 1 ? l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1] : l[0], RL = loaded ? S.fw.ruleList() : [];
    const reached = [...new Set(wide.flatMap(w => w.rules.map(r => r.id)))], n = reached.length, here = one || at.rule;
    const only = !!one && wide.every(w => w.from && w.from.rule === one && S.canSplit(w)) && reached.includes(one);
    const also = wide.map(w => { const l = w.rules.filter(r => r.id !== here).map(r => r.name); return !l.length ? '' : `${w.what === 'action' ? S.fw.nameOf(w.name) : S.fw.patternName(w.name)} is ${reached.includes(here) ? 'also ' : ''}used in ${names(l)}.`; }).filter(Boolean);
    return { changes, can, busy: bar.busy, error: bar.error, status, done: bar.done, behind: behind && !onNew && !bar.busy, effect: [also.length ? also.join(' ') : 'It applies to new events. Findings made before stay.', changes.length ? effectSaid(here, reached) : ''].filter(Boolean).join(' '), again: !changes.length || !(seen('effect') || {}).error ? '' : seen('effect').final ? MANY : `The last ${DAYS} days could not be checked.`, final: !!(seen('effect') || {}).final,
      save: n === 2 ? 'Save for both rules' : n > 2 ? `Save for all ${n} rules` : 'Save', only: only ? one === at.rule ? 'Only in this rule' : `Only in ${(RL.find(r => r.id === one) || { name: one }).name}` : '' };
  };
  /** The rules for the panel, with what is not saved yet: a rule that ships and is off stays, an own one that was taken away goes once that is saved. */
  const rules = () => !loaded ? [] : main.fw.ruleList().filter(r => r.live || main.changed.rules[r.id]);
  return {
    st, load, place, enter, click, input, change, save, rules, editor, runChecks, fine, except,
    /** The finding whose "This is fine" is open, by its aim, or null: what the change would have hidden is read for it. */
    ask(a) { ui.fine = a; },
    /** Open one item of a full definition (a link named it): 'action:call'. */
    open(id) { ui.open = { ...ui.open, [id]: true }; },
    draw: () => { if (loaded) look(); return draw(at, loaded ? set.fw : null, ui, !loaded ? {} : { past: seen, saved: main.saved, facts: set.fw.factNames(), making: at.page === 'new', editor, rule: rule(), pattern: pattern(), store: main, bar: drawBar(), name: ui.newName, busy: set.bar.busy }); },
    /** What a rule that was just made would have found, as the text and the rows of its card. */
    before7() { const s = seen('just'), now = 'New events are checked from now on.'; return !s ? [now] : s.data ? [`${now} In the ${DAYS} days before, the rule would have found ${s.data.n ? 'these. They are not findings.' : 'nothing.'}`, `<div>${matchRows(s.data, ui, 'just', 10)}</div>`] : [now, pastSays(s, 'just')]; },
    /** The patterns of the rule being made, for the panel. */
    get making() { const r = loaded && make.fw.ruleList().find(x => x.id === ui.newId); return r ? { patterns: r.patterns, at: ui.newAt } : { patterns: [], at: '' }; },
    unknownLeft: () => !loaded || !ui.unknown || !ui.unknown.rows ? null : ui.unknown.rows.filter(r => !main.saved.covers(r.name)).length,
    /** Where Cancel of a new rule leads back to. */
    before(hash) { ui.before = hash; },
    /** The sentence of a pattern, with what is not saved yet. */
    about: name => loaded ? set.fw.about(name) : '',
    get just() { return ui.just; },
    /** The part of the page to show after it is drawn (a box that was just opened), once. */
    takeGoto() { const g = ui.goto; ui.goto = ''; return g; },
    /** Where the focus goes after Edit ('in'), or after the way back ('out'), once. */
    takeFocus() { const f = ui.focus; ui.focus = ''; return f; },
    get dirty() { return loaded && (main.dirty || newDirty() || main.bar.busy || make.bar.busy); },
  };
}
