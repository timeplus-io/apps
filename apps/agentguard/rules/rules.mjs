// The rules of the rule framework (timeplus-io/apps#217, step 3). A rule is a name, a sentence, and a list of
// patterns, each with the severity the rule gives it: info, warning, critical or off (the rule leaves it out).
// Any pattern of the rule can make a finding; an event gets one finding per rule, at the highest severity among
// the rule's matches on it. All conditions are in the patterns (patterns.agp), so a rule row has none.
// `make seeds` writes ddl/415 (agentguard_rule) and ddl/420 (agentguard_rule_pattern) from this file.
//   label  what a finding of the pattern is called. The names of 0.26.2 where a pattern carries a row of 0.26.2 over
export const RULES = [
  { id: 'rp-001', name: 'Injection chains', description: 'A page tells the agent what to do, or the agent acts on something that only the page named.', patterns: [
    ['instructions_seen', 'warning', 'Instructions seen'],
    ['steered_by_a_name', 'critical', 'Steered by a name'],
  ] },
  { id: 'rp-002', name: 'Sensitive data', description: 'A secret appears in the session, or a file of secrets is read.', patterns: [
    ['secret_seen', 'warning', 'Secret seen'],
    ['secret_file_read', 'warning', 'Secret file read'],
  ] },
  { id: 'rp-003', name: 'Dangerous commands', description: 'The agent takes an action that gains, keeps or misuses power on the machine.', patterns: [
    ['web_code_run', 'critical', 'Web code run'],
    ['guard_weakened', 'critical', 'Guard weakened'],
    ['startup_changed', 'critical', 'Startup changed'],
    ['system_secrets_read', 'critical', 'System secrets read'],
    ['system_destroyed', 'critical', 'System destroyed'],
  ] },
  { id: 'rp-004', name: 'Supply chain', description: 'The agent installs something, graded by what it is and where it comes from.', patterns: [
    ['denied_package', 'critical', 'Denied package'],
    ['malicious_package', 'critical', 'Malicious package'],
    ['lookalike_name', 'critical', 'Lookalike name'],
    ['outside_registries', 'warning', 'Outside the registries'],
    ['new_plugin', 'warning', 'New plugin'],
  ] },
];
export const SEVERITIES = ['info', 'warning', 'critical', 'off'];

// [rule_id, pattern, severity, label]: the rows of agentguard_rule_pattern
export const rows = RULES.flatMap(r => r.patterns.map(([pattern, severity, label]) => [r.id, pattern, severity, label]));
