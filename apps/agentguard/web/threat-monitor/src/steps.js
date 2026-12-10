// The steps of each threat, what it does not catch, and the views that run it. The Settings tab
// shows the steps as "The pattern", each with the part of the settings that controls it, and the
// limits under them. The "How it works" tab that drew these as a diagram with sample calls and the
// read-only query was removed in 0.21.0: the settings by step are the explanation.
import { SCREENS } from './rules.js';
import { esc } from './evidence.js';

export const STEPS = {
  'rp-001': {
    steps: [
      { name: 'Risky action?', says: 'An install, data sent out, credentials read, a config change, a post, a push or a destructive command.' },
      { name: 'After outside content?', says: 'Within 10 minutes after the session read a web page, an MCP result, an issue, a message or a file.' },
      { name: 'Steered by the content?', says: 'The content reads as instructions, or the action uses what it named and you did not.' },
      { name: 'How serious?', says: 'Critical with a signal, a warning for a push or a post. Without a signal it is only recorded.' }],
    limits: ['Not outside content: the output of build and test commands. Not covered: what a subagent reports back, a tool that fires no hook, and text past the first 20,000 characters of a result.',
      'No model reads the content. The signals are patterns and matching names.',
      'An action more than 60 minutes after the content is never linked to it.', 'What you type yourself is not judged. You own the agent.'],
    views: ['mv_rule_rp001_v6', 'mv_outside_content_v4', 'mv_session_source_v2', 'mv_session_page'],
  },
  'rp-002': {
    steps: [
      { name: 'Collect the text', says: 'What a tool returned and what the agent typed. Images and base64 payloads are skipped.' },
      { name: 'Is there a secret?', says: 'Found by value: key formats, private keys, passwords, random-looking values. Your ignore list is skipped.' },
      { name: 'How far did it go?', says: 'Seen by the model, handled by the agent, or left the machine.' },
      { name: 'Grade and mask', says: 'Left is critical, handled a warning, seen info. Only a fingerprint and a masked form are kept.' }],
    limits: ['A secret written to a file that a later command uploads or pushes is not followed.', 'Images and base64 payloads are not scanned.',
      'A value with no known format and little randomness is missed.', 'Only the first 60,000 characters of a prompt or a reply are scanned.'],
    views: ['mv_rule_rp002_v7', 'mv_rule_rp002_msg_v6', 'mv_secret_flows_v2'],
  },
  'rp-003': {
    steps: [
      { name: 'Split the command', says: 'Into the programs it really runs, also inside sh -c, eval and docker exec.' },
      { name: 'Skip your exceptions', says: 'A program that matches an exception is left out. The rest is still checked.' },
      { name: 'Match the kinds', says: 'Never-run, escape, guard tampering, download and run, persistence, escalation or destruction.' },
      { name: 'Pick the worst, grade', says: 'One finding per call, for its most serious kind. Escalation is a warning by default.' }],
    limits: ['Code handed to an interpreter, such as python -c or a script piped into node, is not inspected.',
      'A command that cannot be parsed is matched on a rough split, and the finding says so.', 'It is an alert. No command is stopped.'],
    views: ['mv_rule_rp003_v7'],
  },
  'rp-004': {
    steps: [
      { name: 'Is it an install?', says: 'Packages, npx tools, MCP servers, plugins, extensions and downloaded scripts go to the inventory.' },
      { name: 'What is known about it?', says: 'Your lists, known malicious packages, and outside content the session read just before.' },
      { name: 'Does a check fire?', says: 'Lookalike name, malicious or denied, script run at once, unusual source, machine-wide, new MCP server.' },
      { name: 'How serious?', says: 'Critical by default for denied, malicious, lookalike, a script, or named by outside content.' }],
    limits: ['Package age and download counts are not checked.', 'A dependency added by editing package.json or requirements.txt is not seen until it is installed.',
      'A named package from the default registry raises nothing, even when it is new to you.'],
    views: ['mv_rule_rp004_v5', 'mv_installs_v5'],
  },
};

/** Every view of a threat: the rule view first, then the views that feed it. */
export const viewsOf = rule => STEPS[rule].views;

/**
 * What is known about a threat's views. `data` is what main.js loaded: { loaded, running: { name:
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
    ? ['This detection is not running', `The view <code>${esc(v.name)}</code> does not exist in this workspace, so ${v.name === SCREENS[rule].view ? 'no finding of this threat is written' : 'the detection does not get what this view prepares'}. Upgrading or reinstalling AgentGuard creates it again.`]
    : st.changed
      ? ['This detection runs a changed query', `The view <code>${esc(v.name)}</code> no longer runs the query AgentGuard ${v.version ? esc(v.version) + ' ' : ''}installed. Findings now come from the changed query, so the steps below may not describe it and some settings may have no effect. Upgrading or reinstalling AgentGuard puts the query back.`]
      : ['This detection is not running', `The view <code>${esc(v.name)}</code> reports the state “${esc(v.state)}”. No finding is written while it is stopped.`];
  return `<section class="card hw-notice" role="status"><div><h2>${say[0]}</h2><p>${say[1]}</p></div></section>`;
}

/** The tag next to a threat's name, on every tab, while one of its views runs a query that was changed by hand. */
export const changedTag = st => st && st.changed ? ' <span class="badge changed" title="A view of this detection no longer runs the query AgentGuard installed. See Settings.">Query changed</span>' : '';
