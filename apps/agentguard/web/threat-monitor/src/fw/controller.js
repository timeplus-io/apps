// The Settings pages of the rule framework (timeplus-io/apps#217): their state, their reads, and what each
// control does. main.js routes #settings/<page> here, hands over the clicks and changes on elements with data-fw,
// and draws what draw() returns. Read only in this version (step 6 of #217 is the editor): the controls open and
// close a part of a page, and nothing is written.
import { Framework, vocabSQL, sourcesSQL, patternRowsSQL, rulesSQL, rulePatternsSQL } from './model.js';
import { draw, head, PAGES } from './view.js';

export function createController({ rows, db, render }) {
  const st = { fw: null, ui: {} };
  const ui = st.ui;

  async function load() {
    try {
      const [vocab, sources, patterns, rules, rulePatterns] = await Promise.all([vocabSQL, sourcesSQL, patternRowsSQL, rulesSQL, rulePatternsSQL].map(f => rows(f(db))));
      st.fw = new Framework({ vocab, sources, patterns, rules, rulePatterns }); ui.error = '';
    } catch (e) { ui.error = 'The settings of the framework could not be read: ' + (e.message || e) + '.'; }
    render();
  }

  // ---- what each control does: open, close, show more, a rule's tab ----
  function click(b) {
    const d = b.dataset;
    switch (d.fw) {
      case 'open': ui.open = ui.open === d.id ? '' : d.id; break;
      case 'more': ui.more = { ...ui.more, [d.id]: !(ui.more || {})[d.id] }; break;
      case 'tab': ui.tab = d.id; break;
      default: return;
    }
    render();
  }
  return {
    st, load, click,
    /** Open one item of a page (a link named it): 'action:call'. */
    open(id) { st.ui.open = id; },
    head: page => head(page),
    draw: (page, only) => draw(page, st.fw, st.ui, only),
    pages: PAGES,
    get dirty() { return false; },
  };
}
