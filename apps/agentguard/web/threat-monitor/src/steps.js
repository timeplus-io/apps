// The views that run the rules (timeplus-io/apps#136, #198). Every rule of the rule framework runs on the same
// views: a call becomes actions, two actions a pattern match, and a rule row that fits either a finding. The
// "Query changed" tag and the notice on a rule's Settings tab are about these.
import { esc } from './evidence.js';

export const VIEWS = ['mv_tool_event_v4', 'mv_action_call', 'mv_action_message', 'mv_pattern_match', 'mv_finding_action', 'mv_finding_pattern'];
const WRITES = new Set(['mv_finding_action', 'mv_finding_pattern']);
/** Every view of a rule: the same for all of them. */
export const viewsOf = () => VIEWS;

/**
 * What is known about the views. `data` is what main.js loaded: { loaded, running: { name:
 * sql }, installed: { name: { sql, app_version } }, stopped: { name: state } }.
 *   missing   a view that does not exist
 *   changed   a view whose running query is not the text AgentGuard recorded when it installed it
 *   stopped   a view that reported a state other than Executing
 * A view with no recorded query cannot be compared and counts as unchanged.
 */
export function viewState(rule, data) {
  const d = data || {}, loaded = !!d.loaded;
  const views = viewsOf(rule).map(name => {
    const running = (d.running || {})[name] || '', inst = (d.installed || {})[name] || null, state = (d.stopped || {})[name] || '';
    return { name, version: inst ? inst.app_version : '', missing: loaded && !running, changed: !!(running && inst && inst.sql && running !== inst.sql), stopped: !!(running && state), state };
  });
  return { loaded, views, changed: views.find(v => v.changed) || null, missing: views.find(v => v.missing) || null, stopped: views.find(v => v.stopped) || null };
}

/** A notice at the top of Settings when a view of the threat is missing, runs a changed query, or is stopped; '' otherwise. */
export function viewNotice(rule, st) {
  if (!st) return '';
  const v = st.missing || st.changed || st.stopped;
  if (!v) return '';
  const say = st.missing
    ? ['This detection is not running', `The view <code>${esc(v.name)}</code> does not exist in this workspace, so ${WRITES.has(v.name) ? 'no finding of this rule is written' : 'the detection does not get what this view prepares'}. Upgrading or reinstalling AgentGuard creates it again.`]
    : st.changed
      ? ['This detection runs a changed query', `The view <code>${esc(v.name)}</code> no longer runs the query AgentGuard ${v.version ? esc(v.version) + ' ' : ''}installed. Findings now come from the changed query, so the rows below may not describe it and some settings may have no effect. Upgrading or reinstalling AgentGuard puts the query back.`]
      : ['This detection is not running', `The view <code>${esc(v.name)}</code> reports the state “${esc(v.state)}”. No finding is written while it is stopped.`];
  return `<section class="card hw-notice" role="status"><div><h2>${say[0]}</h2><p>${say[1]}</p></div></section>`;
}

/** The tag next to a threat's name, on every tab, while one of its views runs a query that was changed by hand. */
export const changedTag = st => st && st.changed ? ' <span class="badge changed" title="A view of this detection no longer runs the query AgentGuard installed. See Settings.">Query changed</span>' : '';
