// The Settings pages of the rule framework (timeplus-io/apps#217): their state, their reads, and what each
// control does. main.js routes #settings/<page> here, hands over the clicks and changes on elements with data-fw,
// and draws what draw() returns. Read only in this version (the editing of step 6 of #217 comes later): the controls
// open and close a part of a page, and nothing is written.
import { Framework, vocabSQL, sourcesSQL, patternRowsSQL, rulesSQL, rulePatternsSQL, unknownSQL } from './model.js';
import { draw, head, PAGES } from './view.js';

export function createController({ rows, db, render }) {
  const st = { fw: null, ui: { open: {}, more: {}, tab: '', unknown: null } };
  const ui = st.ui;

  async function load() {
    try {
      const [vocab, sources, patterns, rules, rulePatterns] = await Promise.all([vocabSQL, sourcesSQL, patternRowsSQL, rulesSQL, rulePatternsSQL].map(f => rows(f(db))));
      st.fw = new Framework({ vocab, sources, patterns, rules, rulePatterns }); ui.error = '';
    } catch (e) { ui.error = 'The settings of the framework could not be read: ' + (e.message || e) + '.'; }
    render();
  }

  // What a page reads when it is opened: Actions, the programs and tools that fit no action. The settings above it do
  // not wait for it, and a failure is said on its line only.
  async function enter(page) {
    if (page !== 'actions') return;
    try { ui.unknown = { rows: (await rows(unknownSQL(db))).map(r => ({ name: String(r.name), times: Number(r.times), sessions: Number(r.sessions), last: r.last })) }; }
    catch (e) { ui.unknown = { error: String(e.message || e) }; }
    render();
  }

  // ---- what each control does: open, close, show more, a rule's tab ----
  function click(b) {
    const d = b.dataset;
    switch (d.fw) {
      case 'open': ui.open = { ...ui.open, [d.id]: !ui.open[d.id] }; break;
      case 'more': ui.more = { ...ui.more, [d.id]: !ui.more[d.id] }; break;
      case 'tab': ui.tab = d.id; break;
      default: return;
    }
    render();
  }
  return {
    st, load, enter, click,
    /** Open one item of a page (a link named it): 'action:call'. */
    open(id) { ui.open = { ...ui.open, [id]: true }; },
    /** Show one rule on the Rules page (a link named it). */
    tab(id) { ui.tab = id; },
    head: page => head(page),
    draw: (page, only) => draw(page, st.fw, st.ui, only),
    pages: PAGES,
    get dirty() { return false; },
  };
}
