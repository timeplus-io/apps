// The two "ask" buttons of the session trace, one for the session and one for the selected turn (#133).
// Where the console can open Tabby, a button hands over a brief (brief.js) and Tabby reads the events
// itself, in its panel over the trace; the caret has the other questions and "See what Tabby gets".
// Where it cannot (an older console, a tab of its own), the button opens the in-page AI summary
// (summary.js) as before, and the caret still shows the brief, to copy into Tabby by hand.
// Nothing is sent before the viewer asks, and a brief holds no recorded content.
import { $, txt, attr, cls, copyText } from './dom.js';
import { turnsOf } from './model.js';
import { turnBrief, sessionBrief, briefText, QUESTIONS } from './brief.js';
import { canHandOff, needsNotice, handOff, outcome, NOTICE } from './handoff.js';
import { SPARK } from './summary.js';

const load = k => { try { return localStorage.getItem('agentMonitor.' + k); } catch { return null; } };
const save = (k, v) => { try { localStorage.setItem('agentMonitor.' + k, v); } catch { /* storage unavailable */ } };
const DOWN = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
const ASKS = ['summarize', 'failed', 'changed', 'ask'];

/**
 * `deps`: { status(fresh) -> Promise of the agent status, context() -> the console context,
 * summary (createSummary), win, db }. Returns { render(s, now), reset() }.
 */
export function createAsk(ui, deps) {
  const win = deps.win, panel = $('brief');
  const box = kind => {
    const root = $('ask-' + kind); cls(root, 'sm', kind === 'turn');
    root.innerHTML = `<div class="split"><button class="btn ai main${kind === 'turn' ? ' sm' : ''}" type="button">${SPARK}<span></span></button>` +
      `<button class="btn ai caret${kind === 'turn' ? ' sm' : ''}" type="button" aria-haspopup="menu" aria-expanded="false">${DOWN}</button></div>` +
      `<span class="sub note" aria-live="polite"></span><div class="menu" role="menu" hidden><span class="mh"></span>` +
      ASKS.map(q => `<button type="button" role="menuitem" data-q="${q}">${QUESTIONS[q].label}</button>`).join('') + `<hr><button type="button" role="menuitem" data-q="see"></button></div>`;
    const B = { root, main: root.querySelector('.main'), label: root.querySelector('.main span'), caret: root.querySelector('.caret'), note: root.querySelector('.note'), menu: root.querySelector('.menu'), mh: root.querySelector('.mh'),
      items: [...root.querySelectorAll('[data-q]')] };
    B.main.onclick = () => { closeMenus(); mode === 'tabby' ? go(kind, 'summarize') : deps.summary.open(kind); };
    B.caret.onclick = e => { e.stopPropagation(); const open = B.menu.hidden; closeMenus(); if (open) { B.menu.hidden = false; attr(B.caret, 'aria-expanded', true); const first = B.items.find(i => !i.hidden && !i.disabled); if (first) first.focus(); } };
    B.menu.onclick = e => { const it = e.target.closest('[data-q]'); if (!it || it.disabled) return; closeMenus(); it.dataset.q === 'see' ? see(kind, 'summarize') : go(kind, it.dataset.q); };
    B.menu.onkeydown = e => {
      const live = B.items.filter(i => !i.hidden && !i.disabled), at = live.indexOf(document.activeElement);
      if (e.key === 'Escape') { closeMenus(); B.caret.focus(); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); live[(at + (e.key === 'ArrowDown' ? 1 : live.length - 1)) % live.length].focus(); }
    };
    return B;
  };
  const boxes = { session: box('session'), turn: box('turn') };
  function closeMenus() { for (const k in boxes) { boxes[k].menu.hidden = true; attr(boxes[k].caret, 'aria-expanded', false); } }
  win.document.addEventListener('click', e => { if (!e.target.closest || !e.target.closest('.ask .menu')) closeMenus(); });

  panel.innerHTML = `<div class="between" style="align-items:flex-start"><div class="col" style="gap:4px"><span class="eyebrow">What Tabby gets</span><h2 id="bf-h"></h2><span class="sub" id="bf-sub"></span></div>` +
    `<div class="acts"><button class="btn sm p primary" id="bf-open" type="button">Open in Tabby</button><button class="btn sm p" id="bf-copy" type="button">Copy brief</button><button class="btn sm p" id="bf-close" type="button">Close</button></div></div>` +
    `<div class="seg" id="bf-q" role="group" aria-label="Question">${ASKS.map(q => `<button type="button" data-q="${q}">${QUESTIONS[q].label.replace('…', '')}</button>`).join('')}</div>` +
    `<div id="bf-ask" hidden><p></p><div class="acts"><button class="btn primary" id="bf-yes" type="button">Open</button><button class="btn" id="bf-no" type="button">Cancel</button></div></div>` +
    `<pre id="bf-text" tabindex="0"></pre>`;

  let status = null, mode = 'none', cur = { s: null, now: 0 }, queued = false, pending = null, copied = 0;
  let shown = null; // the brief in the panel: { kind, q, notice }
  const notes = { session: null, turn: null }; // under each button: { text, bad, until }
  const redraw = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; ui.redraw(); }); };
  deps.status().then(st => { status = st; redraw(); }, () => { status = null; });

  const turnNow = () => { const turns = turnsOf(cur.s, cur.now), turn = turns.find(t => t.n === ui.turn) || null; return { turn, last: turn === turns[turns.length - 1] }; };
  const make = (kind, q) => {
    if (kind === 'session') return sessionBrief(cur.s, cur.now, { db: deps.db, question: q });
    const { turn, last } = turnNow(); return turnBrief(cur.s, turn, cur.now, last, { db: deps.db, question: q });
  };
  /** There is something to ask about: a session, and for a turn question a selected turn. */
  const has = kind => !!cur.s && (kind !== 'turn' || !!turnNow().turn);
  const turnName = () => { const n = turnNow().turn.n; return n ? 'turn ' + n : 'the start of the session'; };

  async function send(kind, q) {
    if (pending || !has(kind)) return;
    const b = make(kind, q), st = status; pending = kind; shown = null; notes[kind] = { text: 'Opening Tabby…', bad: false, until: 0 }; redraw();
    const r = await handOff(win, b), o = outcome(r, b, st);
    pending = null; notes[kind] = { ...o, until: o.bad ? 0 : Date.now() + 8000 }; redraw();
    if (!o.bad) setTimeout(redraw, 8100);
  }
  /** A question from a button or the menu: ask first where Tabby could change the workspace unasked, else hand over. */
  function go(kind, q) {
    if (pending || !has(kind) || mode !== 'tabby' || !status.configured) return;
    if (needsNotice(status, load('tabbyok') === '1')) { shown = { kind, q, notice: true }; redraw(); reveal(); return; }
    send(kind, q);
  }
  function see(kind, q) { if (!has(kind)) return; shown = { kind, q, notice: false }; redraw(); reveal(); }
  const reveal = () => requestAnimationFrame(() => panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));

  $('bf-close').onclick = $('bf-no').onclick = () => { shown = null; redraw(); };
  $('bf-yes').onclick = () => { if (!shown) return; save('tabbyok', '1'); send(shown.kind, shown.q); };
  $('bf-open').onclick = () => { if (shown) go(shown.kind, shown.q); };
  $('bf-q').onclick = e => { const b = e.target.closest('[data-q]'); if (b && shown) { shown = { ...shown, q: b.dataset.q }; redraw(); } };
  $('bf-copy').onclick = async () => { if (!shown || !has(shown.kind)) return; await copyText(briefText(make(shown.kind, shown.q))); copied = Date.now(); redraw(); setTimeout(redraw, 2100); };

  function render(s, now) {
    cur = { s, now };
    const tabby = canHandOff(deps.context(), status, win);
    mode = tabby ? 'tabby' : status && status.available ? 'page' : 'none';
    const ready = !!s && !!status && status.configured, model = (status && status.model) || 'the model';
    for (const kind of ['session', 'turn']) {
      const B = boxes[kind]; B.root.hidden = mode === 'none';
      if (mode === 'none' || !has(kind)) { B.main.disabled = B.caret.disabled = true; continue; }
      const what = kind === 'turn' ? turnName() : 'this session', busy = mode === 'tabby' ? !!pending : deps.summary.busy;
      txt(B.label, mode === 'tabby' ? (kind === 'turn' ? `Summarize ${turnNow().turn.n ? 'turn ' + turnNow().turn.n : 'this part'} in Tabby` : 'Summarize session in Tabby') : kind === 'turn' ? 'AI summary' : 'AI summary of the session');
      B.main.disabled = !ready || busy; B.caret.disabled = false;
      B.main.title = !status.configured ? 'No chat model is set up for Tabby in this workspace. An administrator sets it under Settings.'
        : mode === 'tabby' ? `Opens Tabby over the trace with a new conversation. Tabby reads ${what} with its own queries; the page sends a brief, not the data.`
          : busy ? 'A summary is being written. One at a time.' : `Ask ${model}, the model set up for Tabby in this workspace, to summarize ${kind === 'turn' ? 'the selected turn' : 'this session, turn by turn'}`;
      attr(B.caret, 'aria-label', mode === 'tabby' ? `More questions for Tabby about ${what}` : `The brief for Tabby about ${what}`);
      txt(B.mh, mode === 'tabby' ? `Ask Tabby about ${what}` : `Tabby cannot be opened from here`);
      for (const it of B.items) {
        if (it.dataset.q === 'see') txt(it, mode === 'tabby' ? 'See what Tabby gets' : 'See the brief, to paste into Tabby');
        else { it.hidden = mode !== 'tabby'; it.disabled = !ready || !!pending; }
      }
      B.menu.querySelector('hr').hidden = mode !== 'tabby';
      const n = notes[kind], live = n && (!n.until || n.until > Date.now()) ? n : null;
      txt(B.note, live ? live.text : mode !== 'tabby' ? '' : !status.configured ? 'Set up a model for Tabby in workspace settings' : 'opens Tabby beside the trace');
      cls(B.note, 'bad', !!(live && live.bad)); B.note.hidden = !B.note.textContent;
    }

    if (shown && !has(shown.kind)) shown = null; // the turn of the brief is no longer selected
    panel.hidden = mode === 'none' || !s || !shown;
    if (panel.hidden) return;
    const river = $('river'); // a session brief opens above the session panel, a turn brief between it and the waterfall, like the summary
    if (shown.kind === 'session') { if (panel.nextElementSibling !== river) river.before(panel); }
    else if (panel.previousElementSibling !== river) river.after(panel);
    const b = make(shown.kind, shown.q), n = shown.kind === 'turn' ? turnNow().turn.n : null;
    txt($('bf-h'), (shown.kind === 'turn' ? (n ? `Turn ${n}` : 'Before the first prompt') : 'Whole session') + ' · ' + QUESTIONS[shown.q].label.replace('…', ''));
    txt($('bf-sub'), `${b.chars.toLocaleString('en-US')} characters. No prompt, command or result is in it: Tabby reads the events itself, with these statements` +
      (b.left ? `. The ${b.left} oldest turns are given as one range` : '') + (b.send ? '.' : '. Nothing is sent until you write your question in Tabby.'));
    $('bf-ask').hidden = !shown.notice; $('bf-q').hidden = shown.notice;
    if (shown.notice) txt($('bf-ask').firstChild, NOTICE + ' You are asked this once in this browser.');
    for (const q of $('bf-q').children) attr(q, 'aria-pressed', q.dataset.q === shown.q);
    $('bf-open').hidden = mode !== 'tabby' || shown.notice; $('bf-open').disabled = !ready || !!pending;
    txt($('bf-copy'), Date.now() - copied < 2000 ? 'Copied' : 'Copy brief');
    txt($('bf-text'), briefText(b));
  }

  return { render, reset() { shown = null; notes.session = notes.turn = null; closeMenus(); } };
}
