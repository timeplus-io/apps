// The AI summary of a turn or of the session (#108): two buttons and one panel on the session trace.
// The page builds a digest of what it shows (digest.js) and asks the workspace's model for a summary
// through the app server's completion endpoint (tabby.js). Nothing is sent before the viewer asks.
// Summaries are kept in the page's memory for the visit; nothing is stored on the server.
import { $, txt, html, cls } from './dom.js';
import { esc, clock, num } from './fmt.js';
import { turnsOf, spansOf } from './model.js';
import { turnDigest, sessionDigest, summaryRequest, CAP, FAILED_MAX } from './digest.js';
import { getStatus, complete } from './tabby.js';
import { detailSQL } from './queries.js';
import { pretty } from './trace.js';
import { md } from './md.js';

const load = k => { try { return localStorage.getItem('agentMonitor.' + k); } catch { return null; } };
const save = (k, v) => { try { localStorage.setItem('agentMonitor.' + k, v); } catch { /* storage unavailable */ } };
const SPARK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/></svg>';
const REASON = { length: 'The answer reached the length limit and is cut off.', content_filter: 'The model provider filtered the answer.', refusal: 'The model declined to answer.' };

/**
 * `deps`: { runQuery, status (for tests) }. Returns { render(s, now), reset() }.
 * `ui.turn` is the selected turn, as in the trace.
 */
export function createSummary(ui, cfg, deps) {
  const panel = $('summary'), bTurn = $('sum-turn'), bSes = $('sum-session');
  panel.innerHTML = `<div class="between" style="align-items:flex-start"><div class="col" style="gap:4px"><span class="eyebrow">AI summary</span><h2 id="sm-h"></h2><span class="sub" id="sm-sub"></span></div>` +
    `<div class="acts"><button class="btn sm p" id="sm-stop" type="button">Stop</button><button class="btn sm p" id="sm-again" type="button">Regenerate</button><button class="btn sm p" id="sm-copy" type="button">Copy</button><button class="btn sm p" id="sm-close" type="button">Close</button></div></div>` +
    `<div id="sm-ask" hidden><p id="sm-askt"></p><div class="acts"><button class="btn primary" id="sm-send" type="button">Send and summarize</button><button class="btn" id="sm-cancel" type="button">Cancel</button></div></div>` +
    `<div id="sm-body" class="md" aria-live="polite"></div><p class="sub" id="sm-foot" style="margin:0"></p>`;
  bTurn.innerHTML = SPARK + 'AI summary'; bSes.innerHTML = SPARK + 'AI summary of the session';

  let status = null, cur = { s: null, now: 0 }, shown = null, ask = null, run = null, copied = 0, queued = false;
  const store = new Map(); // key -> { kind, n, text, state, error, thinking, digest, usage, model }
  const redraw = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; ui.redraw(); }); };
  const check = () => (deps.status ? deps.status() : getStatus(cfg)).then(st => { status = st; redraw(); }, () => { status = { available: false }; });
  check();

  const turnNow = () => { const turns = turnsOf(cur.s, cur.now); return { turns, turn: turns.find(t => t.n === ui.turn) || turns[turns.length - 1] }; };
  const keyOf = (kind, n) => cur.s.id + '|' + (kind === 'turn' ? n : 'all');
  const titleOf = e => e.kind === 'turn' ? (e.n ? `Turn ${e.n}` : 'Before the first prompt') : 'Whole session';

  /** Input and result of the failed calls of a turn, for the digest. A call that cannot be read is left out. */
  async function failedDetails(s, turn, last, signal) {
    const failed = spansOf(s, turn, cur.now, last).filter(x => x.kind === 'tool' && x.failed).slice(0, FAILED_MAX), out = new Map();
    await Promise.all(failed.map(async x => {
      const rows = [];
      try { await deps.runQuery(cfg, detailSQL(cfg.db, s.id, x.ref), { signal, onRows: r => rows.push(...r) }); } catch { return; }
      const inv = rows.find(r => r.event_type === 'tool_invoke') || rows[0], done = rows.find(r => r.event_type === 'tool_complete');
      if (inv || done) out.set(x.ref.id, { input: inv ? pretty(inv.tool_input) : '', result: done ? pretty(done.tool_result) : '' });
    }));
    return out;
  }

  function build(kind, n, cap, details) {
    if (kind === 'session') return sessionDigest(cur.s, cur.now, { cap });
    const { turns, turn } = turnNow(), t = turns.find(x => x.n === n) || turn;
    return turnDigest(cur.s, t, cur.now, t === turns[turns.length - 1], { cap, details });
  }

  async function start(kind, n) {
    if (run || !cur.s) return;
    const s = cur.s, key = keyOf(kind, n), ac = new AbortController(), prev = store.get(key), e = { kind, n, text: '', state: 'loading', error: '', thinking: false, digest: null, usage: null, model: status.model };
    store.set(key, e); if (store.size > 60) store.delete(store.keys().next().value);
    shown = key; ask = null; run = { key, ac }; redraw();
    try {
      let details = new Map();
      if (kind === 'turn') { const { turns } = turnNow(), t = turns.find(x => x.n === n); if (t) details = await failedDetails(s, t, t === turns[turns.length - 1], ac.signal); }
      // The server measures the request against its own token budget, which the page cannot read: on "too large", send half.
      for (let cap = CAP, tries = 0; ; cap = Math.floor(Math.min(cap, e.digest.chars) / 2), tries++) { // half of what was sent, not of the limit
        e.digest = build(kind, n, cap, details); e.state = 'waiting'; redraw();
        try {
          e.usage = await complete(cfg, summaryRequest(kind, e.digest), { signal: ac.signal,
            onToken: t => { e.text += t; e.state = 'streaming'; e.thinking = false; redraw(); }, onThinking: () => { if (!e.thinking) { e.thinking = true; redraw(); } } });
          break;
        } catch (err) { if (err.status !== 413 || tries >= 2 || e.text) throw err; }
      }
      e.state = 'done';
    } catch (err) {
      if (ac.signal.aborted) { e.state = 'stopped'; if (!e.text && prev && prev.text) store.set(key, prev); } // a regeneration stopped early keeps the summary it had
      else { e.state = 'error'; e.error = err.message || String(err); if (err.status === 404 || err.status === 503) check(); }
    }
    run = null; redraw();
  }

  /** A click on one of the two buttons: show what is there, ask before the first send, or send. */
  function open(kind) {
    if (!cur.s || !status || !status.configured) return;
    const n = kind === 'turn' ? turnNow().turn.n : null, key = keyOf(kind, n), e = store.get(key);
    if (e && e.state !== 'error' && e.state !== 'stopped') { shown = key; ask = null; }
    else if (run) return;
    else if (load('aiok') !== status.model) { ask = { kind, n, chars: build(kind, n, CAP, new Map()).chars }; shown = null; }
    else start(kind, n);
    redraw(); requestAnimationFrame(() => panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }
  bTurn.onclick = () => open('turn'); bSes.onclick = () => open('session');
  $('sm-send').onclick = () => { if (!ask) return; save('aiok', status.model); start(ask.kind, ask.n); };
  $('sm-cancel').onclick = $('sm-close').onclick = () => { ask = null; shown = null; redraw(); };
  $('sm-stop').onclick = () => { if (run) run.ac.abort(); };
  $('sm-again').onclick = () => { const e = store.get(shown); if (e && !run) start(e.kind, e.n); };
  $('sm-copy').onclick = async () => {
    const e = store.get(shown); if (!e) return;
    try { await navigator.clipboard.writeText(e.text); }
    catch { // the frame may not have clipboard permission: copy through a selection
      const ta = document.createElement('textarea'); ta.value = e.text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch { /* nothing more to try */ } ta.remove();
    }
    copied = Date.now(); redraw(); setTimeout(redraw, 2100);
  };

  function render(s, now) {
    cur = { s, now };
    const ok = !!(status && status.available), ready = ok && status.configured && !!s;
    const hint = !ok ? '' : !status.configured ? 'No chat model is set up for Tabby in this workspace. An administrator sets it under Settings.' : run ? 'A summary is being written. One at a time.' : '';
    for (const [b, what] of [[bTurn, 'the selected turn'], [bSes, 'this session, turn by turn']]) {
      b.hidden = !ok; b.disabled = !ready || !!run;
      b.title = hint || `Ask ${status && status.model ? status.model : 'the model'}, the model set up for Tabby in this workspace, to summarize ${what}`;
    }
    const e = s && shown && shown.startsWith(s.id + '|') ? store.get(shown) : null;
    panel.hidden = !ok || !s || (!e && !ask);
    if (panel.hidden) return;
    // a session summary opens under the header, above the session panel; a turn summary between that panel and the waterfall
    const river = $('river'), kind = e ? e.kind : ask.kind;
    if (kind === 'session') { if (panel.nextElementSibling !== river) river.before(panel); }
    else if (panel.previousElementSibling !== river) river.after(panel);
    const model = (e ? e.model : status.model) || 'the model set up for Tabby';
    $('sm-ask').hidden = !ask || !!e; $('sm-body').hidden = !e; $('sm-foot').hidden = !e;
    for (const id of ['sm-stop', 'sm-again', 'sm-copy']) $(id).hidden = true;
    if (!e) {
      txt($('sm-h'), ask.kind === 'turn' ? (ask.n ? `Turn ${ask.n}` : 'Before the first prompt') : 'Whole session'); txt($('sm-sub'), 'Nothing has been sent yet.');
      html($('sm-askt'), (ask.kind === 'turn'
        ? 'A summary sends this turn to the model: the user’s prompt, the agent’s reply, one line per call (tool names, commands, file names) and the input and result of failed calls.'
        : 'A summary sends this session to the model: for each turn the user’s prompt, the agent’s reply, counts of its calls and the calls that failed.') +
        ` That is about ${num(ask.chars)} characters, sent to <b>${esc(model)}</b>, the model set up for Tabby in this workspace, at the provider your administrator chose. Nothing is stored in Timeplus. You are asked this once per model.`);
      return;
    }
    const d = e.digest, busy = e.state === 'loading' || e.state === 'waiting' || e.state === 'streaming';
    txt($('sm-h'), titleOf(e));
    txt($('sm-sub'), !d ? 'Reading the failed calls…' : `${e.kind === 'turn' ? `${num(d.steps)} lines of calls` : `${num(d.turns)} turns`}, ${num(d.chars)} characters, sent to ${model} · as of ${clock(d.at)}` + (d.running ? ', still running then' : ''));
    $('sm-stop').hidden = !busy; $('sm-again').hidden = busy; $('sm-copy').hidden = busy || !e.text;
    txt($('sm-copy'), Date.now() - copied < 2000 ? 'Copied' : 'Copy'); txt($('sm-again'), e.state === 'error' ? 'Try again' : 'Regenerate');
    cls($('sm-body'), 'wait', !e.text);
    html($('sm-body'), e.text ? md(e.text) : e.state === 'error' ? '' : `<p>${e.state === 'stopped' ? 'Stopped before the model answered.' : e.state === 'loading' ? 'Reading the turn…' : e.thinking ? 'The model is thinking…' : 'Waiting for the model…'}</p>`);
    const u = e.usage, notes = [
      e.state === 'error' ? `<span class="bad">${esc(e.error)}</span>` : '', e.state === 'stopped' && e.text ? 'Stopped: the summary is not complete.' : '',
      u && (u.truncated || u.finishReason) && u.finishReason !== 'stop' ? esc(REASON[u.finishReason] || `The answer ended early (${u.finishReason}).`) : '',
      d && d.left ? (e.kind === 'turn' ? `${num(d.left)} steps in the middle of the turn were left out of what was sent, and counted by type.` : `The ${num(d.left)} oldest turns were left out of what was sent.`) : '',
      e.state === 'done' ? `Written by a model from the recorded calls: it can be wrong, so check a step in the trace before you rely on it.` + (u && (u.tokensIn || u.tokensOut) ? ` ${num(u.tokensIn)} tokens in, ${num(u.tokensOut)} out.` : '') : ''];
    html($('sm-foot'), notes.filter(Boolean).join(' '));
  }

  return { render, reset() { if (run) run.ac.abort(); shown = null; ask = null; } };
}
