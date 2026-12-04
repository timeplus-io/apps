// Handing a brief to Tabby (#133): whether the console can do it, the message, and what to tell the
// viewer about the answer. The console opens its Tabby panel over the page and owns the
// conversation; the page makes no agent call for it. The message itself is sent by the context
// helper (openTabby in tp-context.js).
import { openTabby } from '../../agent-rooms/vendor/tp-context.js';

/**
 * True when the console around the page answers `timeplus:tabby-open` and the agent is on.
 * `ctx` is the current console context, `status` what tabby.js read from `agent/status`.
 * A page in a tab of its own is its own parent: there is no console to ask.
 */
export const canHandOff = (ctx, status, win) => !!(status && status.enabled && win.parent !== win && ctx && (ctx.capabilities || []).includes('tabby-open'));

/**
 * True when the viewer must be told before Tabby opens: the server cannot limit the conversation to
 * queries (older than 3.5.8) and the workspace lets Tabby run changes without asking. `acked` is
 * true once the viewer has agreed in this browser.
 */
export const needsNotice = (status, acked) => !!status && !status.queryOnly && status.writeMode === 'unrestricted' && !acked;
export const NOTICE = 'Tabby can run changes in this workspace without asking. A session holds text the agent read from files and web pages; some of it may try to instruct Tabby.';

/** The `timeplus:tabby-open` fields of a brief (brief.js). Every hand-off asks for a conversation limited to queries. */
export const toMessage = b => ({ request: b.request, context: b.context, send: !!b.send, mode: 'readonly', origin: { label: b.label, ref: b.ref, hash: b.hash } });

const REFUSED = {
  'agent-disabled': 'Tabby is turned off in this workspace.',
  'not-configured': 'Set up a model for Tabby in workspace settings.',
  busy: 'Tabby is answering in another conversation. Try again when it has finished.',
  failed: 'Tabby could not start the conversation. Try again.',
  invalid: 'The console did not accept the brief.',
  'no-answer': 'The console did not answer. Reload the page and try again.'
};

/**
 * What to show under the button after a hand-off: { text, bad }.
 * `r` is the answer of openTabby(), `b` the brief, `status` the agent status.
 * An opened conversation without the limit the page asked for is said plainly: Tabby then follows
 * the workspace's write mode.
 */
export function outcome(r, b, status) {
  if (!r.opened) return { text: REFUSED[r.reason] || r.message || 'Tabby did not open.', bad: true };
  if (!b.send) return { text: 'Your question waits in Tabby, with the context attached.', bad: false };
  if (r.tools === 'query_only') return { text: 'Opened in Tabby. Queries only, no changes.', bad: false };
  const mode = (status && status.writeMode) || '';
  return { text: 'Opened in Tabby. This server does not limit the conversation to queries: ' +
    (mode === 'unrestricted' ? 'Tabby can run changes without asking.' : mode === 'approval' ? 'Tabby asks before it changes anything.' : 'the workspace is read-only for Tabby.'), bad: mode === 'unrestricted' };
}

/** Send the brief and wait for the console's one answer. */
export const handOff = (win, b, opts) => openTabby(win, toMessage(b), opts);
