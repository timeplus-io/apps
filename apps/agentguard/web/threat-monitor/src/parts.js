// Shared settings (timeplus-io/apps#162, #174): the lists stored under rule_id 'shared' that the rule framework
// (#198) still reads. They say how a tool call is read (ag_tool_extract_v2): which argument holds what, how an
// MCP tool name is written, which tools belong to the agent, and which programs run code. What a call does,
// its facts, the patterns and the rules are set on the framework's own Settings pages (fw/). The lists the
// rules of 0.22 read keep their rows but are no longer shown: nothing reads them.
//
// A field is one control; here every field is a list: { kind: 'list', key, ... }, or { kind: 'except',
// label, lists } for lists whose values never count. Pure data and pure functions; main.js draws and edits.

const N = 'name', P = 'pattern';

/**
 * How each list is written and shown. `forms` are the ways a value is added (the first is the
 * default); `kinds` the kinds a value can be (its value_text), chosen when it is added; `shared` that
 * it is a list of rule_id 'shared'; `except` that its values never count.
 * The text is the viewer's: no stream names or setting keys.
 */
export const LISTS = {
  arg_command: { label: 'Command', says: 'Arguments that hold a command line.', forms: [N], add: 'cmdline', shared: true },
  arg_code: { label: 'Code', says: 'Arguments that hold code for an interpreter.', forms: [N], add: 'snippet', shared: true },
  arg_url: { label: 'URL', says: 'Arguments that hold a URL to read or call.', forms: [N], add: 'address', shared: true },
  arg_path: { label: 'File', says: 'Arguments that hold a file or directory.', forms: [N], add: 'document', shared: true },
  arg_cwd: { label: 'Working directory', says: 'Arguments that hold the directory a command runs in.', forms: [N], add: 'folder', shared: true },
  arg_content: { label: 'Content', says: 'Arguments that hold text to write or send.', forms: [N], add: 'note', shared: true },
  role_mcp_form: { label: 'MCP names', says: 'How the name of a tool from outside the agent is written. Group 1 is the server, group 2 the tool.', forms: [P], add: '^mcp__(.+?)__(.+)$', shared: true },
  role_internal: { label: 'Built-in tools', says: 'Tools of the agent itself. What one returns is never outside content.', forms: [N], add: 'notes', shared: true, except: true },
  role_run: { label: 'Programs that run code', says: 'Programs that run what they are given as code: the code they are handed is read as a command or as code.', forms: [N], add: 'tclsh', shared: true,
    kinds: [['shell', 'A shell: -c is a command line'], ['interpreter', 'An interpreter: -c is code']] },
};
export const isShared = key => !!(LISTS[key] && LISTS[key].shared);
export const ruleOf = () => 'shared';

/** The name of a part in a link: "Tools" is `tools`. */
export const slug = title => String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const L = (key, extra = {}) => ({ kind: 'list', key, ...extra });

/** The Shared settings page: one part, how a tool call is read. */
export const SHARED_PARTS = [
  { title: 'Tools', says: 'Which argument of a tool call holds what. A call of a tool nobody knows is read the same way, so a name you add makes a new tool readable for every rule.',
    fields: [...['arg_command', 'arg_code', 'arg_url', 'arg_path', 'arg_cwd', 'arg_content'].map(k => L(k)), L('role_mcp_form'), L('role_run'), { kind: 'except', label: 'Never outside content', lists: [L('role_internal')] }] },
];
for (const p of SHARED_PARTS) p.id = slug(p.title);

/** The parts of a page: Shared settings is the only page of these lists. */
export const partsOf = page => page === 'shared' ? SHARED_PARTS : [];

/** Every list field of a part, also those under an exception. */
export const listsOf = part => part.fields.flatMap(f => f.kind === 'list' ? [f] : f.lists || []).filter(l => l.kind === 'list');
/** Every field of a part that edits a row. */
export const fieldsOf = part => part.fields.flatMap(f => [...(f.key ? [f] : []), ...(f.lists || [])]);

/** Where Shared settings shows a stored row: { name, section, page }, or null for a row it has no control for. */
export function settingPlace(rule, key) {
  for (const part of SHARED_PARTS) for (const f of part.fields) {
    const at = name => ({ name: `${part.title} › ${name}`, section: part.id, page: 'shared' });
    if (f.kind === 'list' && f.key === key) return at(LISTS[key].label);
    for (const l of f.lists || []) if (l.key === key) return at(`${f.label ? f.label + ' › ' : ''}${LISTS[key].label}`);
  }
  return null;
}
