// The views that run the rules (timeplus-io/apps#136, #198). Every rule of the rule framework runs on the same
// views: a call becomes actions, two actions a pattern match, and a rule row that fits either a finding. The
// notice on a rule's Settings tab is about these.
import { esc } from './evidence.js';

export const VIEWS = ['mv_tool_event', 'mv_action_call', 'mv_action_message', 'mv_pattern_match', 'mv_finding_action', 'mv_finding_pattern'];
const WRITES = new Set(['mv_finding_action', 'mv_finding_pattern']);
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

/** A notice at the top of Settings when a view of the rules is missing or stopped; '' otherwise. */
export function viewNotice(rule, st) {
  if (!st) return '';
  const v = st.missing || st.stopped;
  if (!v) return '';
  const say = st.missing
    ? ['This detection is not running', `The view <code>${esc(v.name)}</code> does not exist in this workspace, so ${WRITES.has(v.name) ? 'no finding of this rule is written' : 'the detection does not get what this view prepares'}. Reinstalling AgentGuard creates it again.`]
    : ['This detection is not running', `The view <code>${esc(v.name)}</code> reports the state “${esc(v.state)}”. No finding is written while it is stopped.`];
  return `<section class="card hw-notice" role="status"><div><h2>${say[0]}</h2><p>${say[1]}</p></div></section>`;
}
