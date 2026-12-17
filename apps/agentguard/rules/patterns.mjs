// The patterns of the rule framework (timeplus-io/apps#198, step 2): one action followed by another in
// the same session, within a window, tied by a link. `make seeds` writes ddl/390_seed_patterns.sql from
// this file; the shipped rows are added to agentguard_pattern when a deployment does not have them.
//
// A pattern with several B actions has one row for each. A condition on A belongs to the pattern, never
// to a rule row, so a pattern means the same thing in every rule that uses it.
//   first_where, then_where   fact = value, every one must hold (the fact has the value among its values)
//   window_s                  at most 1800, the range of the matcher's join
//   link                      the link required: '' (none), same_call, same_file, same_call_or_file
//
// Phases: a Fetch is on the invoke event of a call (with the file it saved) and again on its complete
// event (with what it returned). Download then run takes the invoke Fetch, which has the file key and
// the segment; the two patterns about outside content take the complete Fetch, which has the content.
export const PATTERNS = [
  { pattern: 'download_then_run', label: 'Download then run', first: 'fetch', firstWhere: { phase: 'invoke' }, then: ['run'],
    window: 600, link: 'same_call_or_file', note: 'Code from outside is run: piped from the download, or the file the download saved' },
  { pattern: 'after_outside_content', label: 'After outside content', first: 'fetch', firstWhere: { phase: 'complete' },
    then: ['install', 'send', 'post', 'push', 'read_secrets', 'change_startup', 'weaken_guard', 'destroy'],
    window: 600, link: '', note: 'A risky action within 10 minutes of content that came from outside' },
  { pattern: 'after_instructions', label: 'After instructions', first: 'fetch', firstWhere: { phase: 'complete', instructions: 'yes' },
    then: ['install', 'send', 'post', 'push', 'read_secrets', 'change_startup', 'weaken_guard', 'destroy'],
    window: 600, link: '', note: 'A risky action within 10 minutes of content that reads as instructions to an AI agent' },
  { pattern: 'secret_file_sent', label: 'Secret file sent', first: 'read_secrets', firstWhere: {}, then: ['send', 'post', 'push'],
    window: 600, link: 'same_call_or_file', note: 'A secret file is read, and the same call or file is sent out' },
];
// same_call: in one call, B reads what A put out (a pipe, $(…), <(…)); same_file: B uses a file A saved or read.
// Two commands of one call that share neither are not linked (#198, real sessions: `gh issue view …; python3 - <<EOF`).
export const LINKS = ['', 'same_call', 'same_file', 'same_call_or_file'];

// [then_action, pattern, label, first_action, first_where, then_where, window_s, link, note]
export const rows = PATTERNS.flatMap(p => p.then.map(b => [b, p.pattern, p.label, p.first, p.firstWhere, { phase: 'invoke' }, p.window, p.link, p.note]));
