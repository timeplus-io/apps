// A pasted test call (timeplus-io/apps#163): the Test page of the rule framework (fw/, #198) reads each line
// with the very functions the views read calls with.

/** A pasted test: `Tool {json}` is a tool call; anything else a shell command. */
export function parseCall(text) {
  // Tool {…}, or Tool [{…}] as a transcript writes a call (its input in a list of one)
  const t = String(text || '').trim(), m = /^([A-Za-z_][\w.:-]*)\s*(\{[\s\S]*\}|\[\s*\{[\s\S]*\}\s*\])$/.exec(t);
  if (m) {
    try {
      let v = JSON.parse(m[2]);
      if (Array.isArray(v)) v = v.length === 1 ? v[0] : null;
      if (v && typeof v === 'object' && !Array.isArray(v)) return { tool: m[1], input: m[2][0] === '{' ? m[2] : JSON.stringify(v), args: Object.keys(v) };
    } catch { /* a command after all */ }
  }
  return { tool: 'Bash', input: JSON.stringify({ command: t }), args: ['command'] };
}
