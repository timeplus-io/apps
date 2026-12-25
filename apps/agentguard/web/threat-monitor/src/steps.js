// The views that run the rules (timeplus-io/apps#136, #198). Every rule of the rule framework runs on the same
// views: a call becomes actions, actions a pattern match, and a pattern of a rule a finding. The
// notice on a rule's Definition tab is about these.
import { esc } from './evidence.js';

// The three steps of #217: an event is parsed (mv_call) into actions (mv_action), the actions step a pattern
// (mv_pattern_start, mv_pattern_step), and a pattern of a rule gives a finding (mv_rule_match, mv_finding), written
// where the pages and the dashboards read it (mv_security_event). mv_tool_event parses the call for both.
export const VIEWS = ['mv_tool_event', 'mv_call', 'mv_action', 'mv_pattern_start', 'mv_pattern_step', 'mv_rule_match', 'mv_finding', 'mv_security_event'];
const WRITES = new Set(['mv_rule_match', 'mv_finding', 'mv_security_event']);
/** Every view of a rule: the same for all of them. */
export const viewsOf = () => VIEWS;

/**
 * What is known about the views. `data` is what main.js loaded: { loaded, running: { name: sql }, stopped: { name: state } }.
 *   missing   a view that does not exist
 *   stopped   a view that reported a state other than Executing
 */
export function viewState(rule, data) {
  const d = data || {}, loaded = !!d.loaded;
  const views = viewsOf(rule).map(name => {
    const running = (d.running || {})[name] || '', state = (d.stopped || {})[name] || '';
    return { name, missing: loaded && !running, stopped: !!(running && state), state };
  });
  return { loaded, views, missing: views.find(v => v.missing) || null, stopped: views.find(v => v.stopped) || null };
}

/** A notice at the top of Definition when a view of the rules is missing or stopped; '' otherwise. */
export function viewNotice(rule, st) {
  if (!st) return '';
  const v = st.missing || st.stopped;
  if (!v) return '';
  const say = st.missing
    ? ['This detection is not running', `The view <code>${esc(v.name)}</code> does not exist in this workspace, so ${WRITES.has(v.name) ? 'no finding of this rule is written' : 'the detection does not get what this view prepares'}. Reinstalling AgentGuard creates it again.`]
    : ['This detection is not running', `The view <code>${esc(v.name)}</code> reports the state “${esc(v.state)}”. No finding is written while it is stopped.`];
  return `<section class="card hw-notice" role="status"><div><h2>${say[0]}</h2><p>${say[1]}</p></div></section>`;
}
