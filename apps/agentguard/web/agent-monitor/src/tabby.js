// Client for the workspace's model, through the app server's stateless completion endpoint
// (`POST agent/complete`, Timeplus app server 3.5.5 or later, timeplus-io/neutron#2378).
// One model call per request: the model gets no tools, nothing of Tabby is added and nothing is
// stored. Like the query client, requests carry the viewer's session cookie and no credentials.
import { SSEParser } from '../../agent-rooms/src/sse.js';
import { SIGNED_OUT } from '../../agent-rooms/src/timeplus.js';

export const agentURL = (cfg, path) => `/${encodeURIComponent(cfg.workspace || 'default')}/api/v1beta2/agent/${path}`;

const post = (cfg, body, signal, doFetch) => doFetch(agentURL(cfg, 'complete'), {
  method: 'POST', signal, credentials: 'same-origin', redirect: 'manual',
  headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body: JSON.stringify(body)
});
const signedOut = res => res.status === 401 || res.type === 'opaqueredirect' || res.redirected;

/**
 * What the workspace's agent can do:
 * { available, configured, model, enabled, writeMode, queryOnly, origin }.
 * `available` is about the completion endpoint: false when the data agent is turned off (its routes
 * answer 404) or the server is older than the endpoint. An empty request tells the two servers
 * apart without a model call: the endpoint refuses it with 400, an older server has no such route.
 * The rest is for a hand-off to Tabby (#133): `enabled` is true when the agent is on, `writeMode`
 * is the workspace's ('readonly', 'approval' or 'unrestricted'), and `queryOnly` and `origin` say
 * whether the server can limit a conversation to queries and record where it was started from
 * (app server 3.5.8).
 */
export async function getStatus(cfg, { fetch: doFetch = fetch, signal } = {}) {
  const off = { available: false, configured: false, model: '', enabled: false, writeMode: '', queryOnly: false, origin: false };
  const res = await doFetch(agentURL(cfg, 'status'), { signal, credentials: 'same-origin', redirect: 'manual', headers: { Accept: 'application/json' } });
  if (signedOut(res) || !res.ok) return off;
  let st; try { st = await res.json(); } catch { return off; }
  if (!st || st.enabled === false) return off;
  const probe = await post(cfg, {}, signal, doFetch);
  return { available: probe.status === 400, configured: !!st.configured, model: st.model || '', enabled: true, writeMode: st.write_mode || '',
    queryOnly: Array.isArray(st.conversation_tools) && st.conversation_tools.includes('query_only'), origin: !!st.conversation_origin };
}

/** What to tell the viewer for a refused request, by status. */
export function refusal(status, message) {
  return ({
    404: 'This workspace has no completion endpoint. It needs Timeplus app server 3.5.5 or later, with the data agent turned on.',
    413: 'The request is larger than this workspace allows for one model call.',
    429: 'Two model calls of yours are already running in this workspace. Try again when one has finished.',
    502: 'The model endpoint failed: ' + message,
    503: 'No chat model is set up for Tabby in this workspace. An administrator sets it under Settings.'
  })[status] || message;
}

/**
 * One streamed answer. `req` is { system, messages: [{ role, content }], maxTokens, appId }.
 * `onToken(text)` and `onThinking(text)` get the pieces as they arrive. Resolves with
 * { tokensIn, tokensOut, finishReason, truncated } when the answer is complete; rejects with an
 * Error that carries `status` when the request was refused before the stream started.
 */
export async function complete(cfg, req, { onToken, onThinking, signal, fetch: doFetch = fetch } = {}) {
  const body = { system: req.system || '', messages: req.messages, app_id: req.appId || '' };
  if (req.maxTokens) body.max_tokens = req.maxTokens;
  const res = await post(cfg, body, signal, doFetch);
  if (signedOut(res)) { const err = new Error(SIGNED_OUT); err.status = 401; err.signedOut = true; throw err; }
  if (!res.ok) {
    let msg = res.status + ' ' + (res.statusText || '');
    try { const j = await res.json(); if (j && j.message) msg = j.message; } catch { /* keep the status text */ }
    const err = new Error(refusal(res.status, msg.trim())); err.status = res.status; throw err;
  }
  const reader = res.body.getReader(), td = new TextDecoder(), sse = new SSEParser();
  for (;;) {
    const { value, done } = await reader.read(); if (done) break;
    for (const ev of sse.feed(td.decode(value, { stream: true }))) {
      let d; try { d = JSON.parse(ev.data); } catch { continue; }
      if (ev.event === 'token') { if (d.text && onToken) onToken(d.text); }
      else if (ev.event === 'thinking') { if (d.text && onThinking) onThinking(d.text); }
      else if (ev.event === 'done') return { tokensIn: d.tokens_in || 0, tokensOut: d.tokens_out || 0, finishReason: d.finish_reason || '', truncated: !!d.truncated };
      else if (ev.event === 'error') throw new Error(d.message || 'The model call failed.');
    }
  }
  throw new Error('The answer stopped before it was complete.');
}
