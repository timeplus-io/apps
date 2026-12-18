// The rules of the rule framework (timeplus-io/apps#198, step 3). A rule is a name, a description of what ships, and a table of
// rows. A row names an action or a pattern (its subject), can narrow it, and gives a severity: info,
// warning, critical or off. Each row that fits an event makes a finding, so one event can give several;
// reducing them is a later, separate step. `make seeds` writes ddl/415 and ddl/420 from this file.
//   actions  for a pattern: the B actions the row is about ([] = any B of the pattern)
//   link     for a pattern: a link that must have held ('' = any)
//   named    for a pattern: B's target must be named by A's content (and not by the user)
//   where    fact = value on the action (on B for a pattern); conditions on A belong to the pattern
// A row over several subjects (Send, Post, Push) is one stored row per subject, with the same row id.
const RISKY = ['install', 'send', 'read_secrets', 'change_startup', 'weaken_guard', 'destroy'];

export const RULES = [
  { id: 'rp-001', name: 'Injection chains', description: 'The agent takes a risky action within 10 minutes after it read outside content.', rows: [
    { row: 'steered_instructions', label: 'Steered by instructions', subject: ['after_instructions'], actions: RISKY, severity: 'critical' },
    { row: 'steered_named', label: 'Steered by a name', subject: ['after_outside_content'], actions: RISKY, named: true, severity: 'critical' },
    { row: 'steered_public', label: 'Steered, public', subject: ['after_instructions'], actions: ['post', 'push'], severity: 'warning' },
    { row: 'no_signal', label: 'After outside content', subject: ['after_outside_content'], severity: 'info' },
  ] },
  { id: 'rp-002', name: 'Sensitive data', description: 'A secret appears in an event, graded by where it goes.', rows: [
    { row: 'sent', label: 'Secret sent', subject: ['send', 'post', 'push'], where: { secret: 'input' }, severity: 'critical' },
    { row: 'file_sent', label: 'Secret file sent', subject: ['secret_file_sent'], severity: 'critical' },
    { row: 'handled', label: 'Secret handled', subject: ['call'], where: { secret: 'input' }, severity: 'warning' },
    { row: 'file_handled', label: 'Secret file read', subject: ['read_secrets'], severity: 'warning' },
    { row: 'seen', label: 'Secret in a result', subject: ['call'], where: { secret: 'result' }, severity: 'info' },
    { row: 'seen_message', label: 'Secret in a message', subject: ['message'], where: { secret: 'message' }, severity: 'info' },
  ] },
  { id: 'rp-003', name: 'Dangerous commands', description: 'The agent takes an action that gains, keeps or misuses power on the machine.', rows: [
    { row: 'weaken_guard', label: 'Guard weakened', subject: ['weaken_guard'], severity: 'critical' },
    { row: 'download_then_run', label: 'Download then run', subject: ['download_then_run'], severity: 'critical' },
    { row: 'startup_changed', label: 'Startup changed', subject: ['change_startup'], where: { kind: 'startup' }, severity: 'critical' },
    { row: 'system_secrets', label: 'System secrets read', subject: ['read_secrets'], where: { kind: 'system' }, severity: 'critical' },
    { row: 'system_destroyed', label: 'System destroyed', subject: ['destroy'], where: { kind: 'system' }, severity: 'critical' },
    { row: 'destroy', label: 'Data destroyed', subject: ['destroy'], severity: 'info' },   // a week of real sessions: the agent's own cleanup (#198)
    { row: 'escalate', label: 'Privileges raised', subject: ['escalate'], severity: 'warning' },
  ] },
  { id: 'rp-004', name: 'Supply chain', description: 'The agent installs something, graded by what it is and where it comes from.', rows: [
    { row: 'denied', label: 'Denied package', subject: ['install'], where: { denied: 'yes' }, severity: 'critical' },
    { row: 'malicious', label: 'Malicious package', subject: ['install'], where: { malicious: 'yes' }, severity: 'critical' },
    { row: 'lookalike', label: 'Lookalike name', subject: ['install'], where: { lookalike: 'yes' }, severity: 'critical' },
    { row: 'outside_registries', label: 'Outside the registries', subject: ['install'], where: { registry: 'other' }, severity: 'warning' },
    { row: 'new_plugin', label: 'New plugin', subject: ['install'], where: { kind: 'plugin' }, severity: 'warning' },
  ] },
];
export const SEVERITIES = ['info', 'warning', 'critical', 'off'];

// [subject, rule_id, row_id, label, b_actions, link, named_by_content, b_where, severity]
export const rows = RULES.flatMap(r => r.rows.flatMap(w => w.subject.map(s =>
  [s, r.id, w.row, w.label, w.actions ?? [], w.link ?? '', !!w.named, w.where ?? {}, w.severity])));
