// The patterns and rules of the framework (timeplus-io/apps#198), run in the page for the Test page: the
// same conditions as mv_pattern_match, mv_finding_action and mv_finding_pattern (a unit test checks the
// design's cases against both). Pure.

const has = (facts, f, v) => Array.isArray((facts || {})[f]) && facts[f].includes(v);
const fits = (facts, where) => Object.entries(where || {}).every(([f, v]) => has(facts, f, v));
const files = keys => (keys || []).filter(k => k.startsWith('file:'));

/**
 * The actions of a test session, one row per action: `events` are { call, phase, t (seconds), tool, out } with
 * `out` what ag_actions returned ({ actions, facts }). The facts of the event and of the action are
 * merged, the action's own winning, as mv_action_call merges them.
 */
export function actionRows(events) {
  return events.flatMap(e => (e.out.actions || []).map(a => ({
    call: e.call, phase: e.phase, t: e.t, event: `${e.call}:${e.phase}`, tool: e.tool || '', action: a.action, segment: a.segment || 0, fed_by: a.fed_by || [],
    target: a.target || '', keys: a.keys || [], matched_by: a.matched_by || '', facts: { ...(e.out.facts || {}), ...(a.facts || {}) }, ownFacts: a.facts || {}, content: e.content || '',
  })));
}

/** The pattern matches of a session. `patterns` are rows of agentguard_pattern. */
export function matchPatterns(rows, patterns) {
  const out = [];
  for (const b of rows) for (const p of patterns) {
    if (!p.enabled || p.then_action !== b.action || !fits(b.facts, p.then_where)) continue;
    for (const a of rows) {
      if (a.action !== p.first_action || a.t > b.t || b.t - a.t > Number(p.window_s)) continue;
      if (!(a.event !== b.event || a.segment < b.segment || (a.segment === b.segment && a.action !== b.action) || b.fed_by.includes(a.action))) continue;
      if (!fits(a.facts, p.first_where)) continue;
      const link = a.event === b.event && b.fed_by.includes(a.action) ? 'same_call' : files(a.keys).some(k => b.keys.includes(k)) ? 'same_file' : '';
      if (p.link && p.link !== link && !(p.link === 'same_call_or_file' && link)) continue;
      const named = b.target !== '' && has(b.facts, 'named_by_user', 'no') && a.content.toLowerCase().includes(b.target.toLowerCase())
        && !String(a.tool || '').toLowerCase().includes(b.target.toLowerCase());   // as the matcher: a tool named after the target
      out.push({ pattern: p.pattern, label: p.label, link, named, seconds: Math.round(b.t - a.t), a, b });
    }
  }
  return out;
}

/** The findings of a session, as the two finding views make them. `rules` and `ruleRows` are the stored rows. */
export function findings(rows, matches, rules, ruleRows) {
  const on = new Map(rules.filter(r => r.enabled !== false).map(r => [r.rule_id, r])), out = [];
  for (const r of ruleRows) {
    if (r.severity === 'off' || !on.has(r.rule_id)) continue;
    for (const x of rows) if (x.action === r.subject && fits(x.facts, r.b_where)) out.push({ rule: r.rule_id, row: r.row_id, label: r.label, severity: r.severity, call: x.call, what: x.target || x.action });
    for (const m of matches) {
      if (m.pattern !== r.subject) continue;
      if ((r.b_actions || []).length && !r.b_actions.includes(m.b.action)) continue;
      if (r.link && r.link !== m.link) continue;
      if (r.named_by_content && !m.named) continue;
      if (!fits(m.b.facts, r.b_where)) continue;
      out.push({ rule: r.rule_id, row: r.row_id, label: r.label, severity: r.severity, call: m.b.call, first: m.a.call, what: m.b.target || m.b.action });
    }
  }
  return out;
}

/** Why a pattern matched, in words: "Call 1 fetched get.example.sh and call 2 ran the same file, 65 seconds later." */
export function why(m, verbs = {}) {
  const v = a => verbs[a.action] || a.action;
  const what = a => a.target ? `${v(a)} ${a.target}` : v(a);
  if (m.link === 'same_call') return `Call ${m.b.call} ${what(m.a)} and ${what(m.b)} in one command.`;
  const tail = m.seconds ? `, ${m.seconds} seconds later` : '';
  if (m.link === 'same_file') return `Call ${m.a.call} ${what(m.a)} and call ${m.b.call} used the same file (${files(m.a.keys).find(k => m.b.keys.includes(k)).slice(5)})${tail}.`;
  return `Call ${m.a.call} ${what(m.a)}, then call ${m.b.call} ${what(m.b)}${tail}.`;
}
