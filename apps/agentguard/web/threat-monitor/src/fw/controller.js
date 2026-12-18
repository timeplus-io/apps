// The Settings pages of the rule framework (timeplus-io/apps#198, step 4): their state, their reads and
// saves, and what each control does. main.js routes #settings/<page> here, hands over the clicks, changes
// and typing on elements with data-fw or data-fwin, and draws what draw() returns.
import { Framework, RUN_KINDS, vocabSQL, patternsSQL, rulesSQL, ruleRowsSQL, vocabInForceSQL, testActionsSQL } from './model.js';
import { actionRows, matchPatterns, findings } from './match.js';
import { draw, head, PAGES } from './view.js';
import { parseCall } from '../testbox.js';

const slug = s => String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'x$1').slice(0, 40);

export function createController({ rows, db, render, user = 'console' }) {
  const st = { fw: null, ui: { values: {}, errors: {}, test: {} }, stored: null };
  const ui = st.ui, set = (id, msg) => { ui.errors[id] = msg; };
  const val = id => ui.values[id] ?? '';

  async function load() {
    try {
      const [vocab, patterns, rules, rrows] = await Promise.all([vocabSQL, patternsSQL, rulesSQL, ruleRowsSQL].map(f => rows(f(db))));
      st.stored = { vocab, patterns, rules, rows: rrows };
      st.fw = new Framework(st.stored); ui.error = '';
    } catch (e) { ui.error = 'The settings of the framework could not be read: ' + (e.message || e) + '.'; }
    render();
  }
  async function save() {
    const fw = st.fw;
    if (!fw || !fw.dirty || ui.saving) return;
    ui.saving = true; ui.note = 'Saving…'; render();
    try {
      const started = Date.now(), names = fw.vocab.dirty;
      for (const sql of fw.saveSQL(db, user)) await rows(sql);
      // the names reach the views through a roll-up made every 5 seconds; patterns and rules at once
      if (names) for (let i = 0; i < 30; i++) { const [r] = await rows(vocabInForceSQL(db)); if (r && Number(r.ts) >= started) break; await new Promise(d => setTimeout(d, 1000)); }
      ui.saving = false; await load();
      ui.note = 'Saved. The running views use the new settings from the next call.';
    } catch (e) { ui.saving = false; ui.note = 'Not saved: ' + (e.message || e); }
    render();
  }
  async function test() {
    const lines = String(val('test-calls')).split('\n').map(l => l.trim()).filter(Boolean).slice(0, 20), gap = Math.max(0, Math.min(1800, Number(val('test-gap') || 65)));
    if (!lines.length) { set('test', 'Type a call, one per line'); render(); return; }
    ui.test = { ...ui.test, loading: true }; set('test', ''); render();
    try {
      const calls = lines.map(parseCall), out = await rows(testActionsSQL(db, calls));
      const events = out.map(r => ({ call: Number(r.n), tool: (calls[Number(r.n) - 1] || {}).tool || '', phase: r.type === 'tool_complete' ? 'complete' : 'invoke', t: (Number(r.n) - 1) * gap + (r.type === 'tool_complete' ? 0.5 : 0), out: JSON.parse(r.y || '{}') }));
      const acts = actionRows(events), s = st.stored, matches = matchPatterns(acts, new Framework(s).patterns.all());
      ui.test = { loading: false, result: { calls: lines.map(text => ({ text })), rows: acts, matches, findings: findings(acts, matches, new Framework(s).rules.all(), new Framework(s).rows.all()) } };
    } catch (e) { ui.test = { loading: false }; set('test', 'Could not be checked: ' + (e.message || e)); }
    render();
  }

  // ---- what each control does ----
  function click(b) {
    const fw = st.fw, d = b.dataset, act = d.fw;
    if (act === 'save') return save();
    if (act === 'test') return test();
    if (!fw && act !== 'cancel') return;
    ui.note = '';
    switch (act) {
      case 'discard': fw.discard(); ui.errors = {}; ui.form = ''; break;   // a form open on what is thrown away closes with it
      case 'open': ui.open = ui.open === d.id ? '' : d.id; break;
      case 'more': ui.more = { ...ui.more, [d.id]: !(ui.more || {})[d.id] }; break;
      case 'open-fact': ui.openFact = ui.openFact === d.id ? '' : d.id; break;
      case 'tab': ui.tab = d.id; ui.form = ''; break;
      case 'cancel': ui.form = ''; ui.errors = {}; break;
      case 'new-action': case 'new-pattern': case 'new-rule': case 'new-row': ui.form = act; break;
      case 'new-fact': ui.form = 'new-fact|' + d.action; break;
      // actions and facts
      case 'add-value': { const id = `${d.key}|${d.form}`, run = d.key === 'action:run' && d.form === 'program',   // its kind is a box that always shows one: send what it shows
        e = fw.addValue(d.key, String(val('add|' + id)).trim(), d.form, String(val('kind|' + id)).trim() || (run ? RUN_KINDS[0][0] : '')); set(id, e); if (!e) { ui.values['add|' + id] = ''; ui.values['kind|' + id] = ''; } break; }
      case 'rm-value': fw.removeValue(d.key, d.value, d.form); break;
      case 'add-fact-value': { const k = d.key, form = val('fform|' + k) || 'host', text = String(val('ftext|' + k)).trim();
        const e = !text && !['allow', 'canary', 'package', 'number'].includes(form) ? 'Give the value the fact takes' : fw.addValue(k, String(val('fadd|' + k)).trim(), form, text);
        set(k, e); if (!e) { ui.values['fadd|' + k] = ''; ui.values['ftext|' + k] = ''; } break; }
      case 'add-action': { const label = String(val('na-label')).trim(), e = fw.addAction(slug(label), label, String(val('na-meaning')).trim()); set('new-action', e); if (!e) { ui.form = ''; ui.open = 'action:' + slug(label); ui.values['na-label'] = ui.values['na-meaning'] = ''; } break; }
      case 'add-fact': { const label = String(val('nf-label')).trim(), e = fw.addFact(slug(label), label, String(val('nf-meaning')).trim(), d.action); set('new-fact', e); if (!e) { ui.form = ''; ui.openFact = slug(label); ui.values['nf-label'] = ui.values['nf-meaning'] = ''; } break; }
      // patterns
      case 'switch-pattern': fw.switchPattern(d.id, b.checked); break;
      case 'rm-then': edit(d.id, p => ({ ...p, then: p.then.filter(x => x !== d.action) })); break;
      case 'add-then': { const a = val('pthen|' + d.id) || b.parentElement.querySelector('select').value; if (a) edit(d.id, p => ({ ...p, then: [...p.then, a] })); break; }
      case 'rm-where': edit(d.id, p => { const w = { ...p.firstWhere }; delete w[d.fact]; return { ...p, firstWhere: w }; }); break;
      case 'add-where': { const f = val('pwf|' + d.id) || b.parentElement.querySelector('select').value, v = String(val('pwv|' + d.id)).trim();
        if (!v) { set('pattern:' + d.id, 'Give the value the fact must have'); break; }
        edit(d.id, p => ({ ...p, firstWhere: { ...p.firstWhere, [f]: v } })); ui.values['pwv|' + d.id] = ''; break; }
      case 'set-link': edit(d.id, p => ({ ...p, link: d.link })); break;
      case 'add-pattern': { const label = String(val('np-label')).trim(), first = val('np-first') || 'fetch', then = val('np-then') || b.closest('section').querySelector('[data-fwin="np-then"]').value;
        if (label && fw.patternList().some(p => p.pattern === slug(label))) { set('new-pattern', 'A pattern with this name already exists'); break; }
        const e = fw.setPattern({ pattern: slug(label), label, first, firstWhere: {}, thenWhere: { phase: 'invoke' }, then: [then], window: Math.round(Number(val('np-window') || 10) * 60), link: val('np-link') || '', enabled: true });
        set('new-pattern', fw.patternList().some(p => p.pattern === slug(label)) && e === '' ? '' : e); if (!e) { ui.form = ''; ui.open = 'pattern:' + slug(label); } break; }
      // rules
      case 'rm-row': fw.setSeverity(d.id, d.row, 'off'); break;
      case 'add-rule': { const name = String(val('nu-name')).trim(), id = slug(name).replace(/_/g, '-').slice(0, 31), e = fw.addRule(/^[a-z]/.test(id) ? id : 'r-' + id, name, val('nu-description'));
        set('new-rule', e); if (!e) { ui.form = ''; ui.tab = /^[a-z]/.test(id) ? id : 'r-' + id; ui.values['nu-name'] = ui.values['nu-description'] = ''; } break; }
      case 'rename-rule': { const r = fw.ruleList().find(x => x.id === d.id); if (r) { ui.form = 'rename-rule|' + d.id; ui.values['rn-name'] = r.name; ui.values['rn-description'] = r.description; set('rename-rule', ''); } break; }
      case 'save-rename': { const e = fw.renameRule(d.id, val('rn-name'), val('rn-description')); set('rename-rule', e); if (!e) ui.form = ''; break; }
      case 'add-row': { const label = String(val('nr-label')).trim(), subject = val('nr-subject') || b.closest('.tbox').querySelector('[data-fwin="nr-subject"]').value;
        const pat = fw.patternList().find(p => p.pattern === subject), f = val('nr-fact'), v = String(val('nr-value')).trim();
        const e = f && !v ? 'Give the value the fact must have' : fw.addRow(d.id, { row: slug(label), label, subjects: [subject], actions: pat ? pat.then.filter(x => ui.values['nr-then|' + x]) : [],
          link: pat ? val('nr-link') : '', named: pat ? !!ui.values['nr-named'] : false, where: f ? { [f]: v } : {}, severity: val('nr-severity') || 'warning' });
        set('new-row', e); if (!e) { ui.form = ''; for (const k of Object.keys(ui.values)) if (k.startsWith('nr-')) delete ui.values[k]; } break; }
    }
    render();
  }
  function edit(name, change) {
    const p = st.fw.patternList().find(x => x.pattern === name);
    if (!p) return;
    set('pattern:' + name, st.fw.setPattern(change(p)));
  }
  /** Typing and choosing: kept, and some choices apply at once. */
  function change(el) {
    const id = el.dataset.fwin, v = el.type === 'checkbox' ? el.checked : el.value;
    if (id) ui.values[id] = v;
    const fw = st.fw;
    if (!fw) return;
    if (el.dataset.fw === 'severity') { fw.setSeverity(el.dataset.id, el.dataset.row, el.value); render(); return; }
    if (!id) return;
    const [k, name] = id.split('|');
    if (k === 'pfirst') { edit(name, p => ({ ...p, first: v })); render(); }
    else if (k === 'pwin') { const m = Number(v); edit(name, p => ({ ...p, window: Math.round(m * 60) })); render(); }
    else if (k === 'nr-subject' || k === 'fform') render();
  }
  return {
    st, load, click, change,
    /** Open one item of a page (a link named it): 'action:call'. */
    open(id) { st.ui.open = id; },
    input(el) { if (el.dataset.fwin) st.ui.values[el.dataset.fwin] = el.type === 'checkbox' ? el.checked : el.value; },
    head: page => head(page),
    draw: (page, only) => draw(page, st.fw, st.ui, only),
    pages: PAGES,
    get dirty() { return !!(st.fw && st.fw.dirty); },
  };
}
