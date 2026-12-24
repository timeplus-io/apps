// The "Lineage" tab of a threat (timeplus-io/apps#153): the streams and views a call passes through
// before it becomes a finding of this threat, from the events of every agent to the findings. The
// graph is the console's own Data Lineage, limited to those resources and shown in a frame
// (timeplus-io/axion#4509); this page draws no graph.
//
// Which resources belong to a threat is worked out from the topology the app server returns, not
// kept as a list: everything that is downstream of FROM and upstream of one of the views that write
// findings, and TO. That view is found too: mv_security_event, which writes every finding of the rule framework
// to TO (#217); every rule has the same path. A new version of a view, or a new helper view, is therefore
// picked up with no change here.
//
// The functions the views of the path call are added (timeplus-io/apps#155): a function has no input, so
// it is never downstream of FROM, and it is taken by its edge to a resource of the path instead. The
// topology has functions only when read with extraResources=udf, and then every function of the
// workspace, used or not. The console draws them from Timeplus Web 3.5.10; an older one leaves out an
// id it does not know, so they are always listed and the text around the frame does not count them.
//
// Pure: the topology in, a list or markup out. main.js reads the topology and keeps the state.
import { esc } from './evidence.js';

export const FROM = 'agentguard_cim_event', TO = 'agentguard_security_events';
export const CAPABILITY = 'lineage-embed';

// A node's `id` is the bare name; an edge names its ends as `db.name`, and for a function by the bare
// name again (timeplus-io/neutron#2388). Both are compared as `db.name`.
const nodeKey = (n, db) => `${n.db || db}.${n.id}`;
const endKey = (s, db) => String(s).includes('.') ? String(s) : `${db}.${s}`;
const isFn = n => n.type === 'udf';
const KIND = n => isFn(n) ? 'Function' : n.type === 'MaterializedView' ? 'Materialized view' : n.type === 'View' ? 'View'
  : n.type === 'Stream' ? ((n.properties || {}).engine === 'MutableStream' ? 'Mutable stream' : 'Stream') : String(n.type || '');

function reach(start, next) {
  const seen = new Set(start), todo = [...start];
  while (todo.length) for (const k of next.get(todo.pop()) || []) if (!seen.has(k)) { seen.add(k); todo.push(k); }
  return seen;
}

/**
 * The resources of one threat, in the order a call passes through them.
 * @param {{nodes: object[], edges: {source: string, target: string}[]}} topology  the answer of GET …/topology?db=&extraResources=udf
 * @param {string} db    the app's database
 * @param {string} rule  'rp-001'
 * @returns {{nodes: {id: string, name: string, kind: string, reads: string[], writes: string[]}[], finals: string[],
 *   functions: {id: string, name: string, kind: string, calledBy: string[]}[]}}
 *   `id` is the form the console's lineage uses: `db`.`name` in backticks, and `name` alone for a
 *   function, which belongs to the workspace. `reads`, `writes` and `calledBy` are names within the
 *   path. `functions` are those with an edge to a resource of the path, by name. Empty when the rule's
 *   views, FROM or TO are not in the topology.
 */
export function ruleLineage(topology, db, rule) {
  const nodes = new Map(((topology || {}).nodes || []).map(n => [nodeKey(n, db), n]));
  const edges = ((topology || {}).edges || []).map(e => [endKey(e.source, db), endKey(e.target, db)]).filter(([a, b]) => nodes.has(a) && nodes.has(b));
  const down = new Map(), up = new Map(), calls = new Map();   // calls: a function, and what its edges join it to
  for (const [a, b] of edges) {
    const fa = isFn(nodes.get(a)), fb = isFn(nodes.get(b));
    if (fa || fb) { if (fa !== fb) { const [f, k] = fa ? [a, b] : [b, a]; (calls.get(f) || calls.set(f, []).get(f)).push(k); } continue; }
    (down.get(a) || down.set(a, []).get(a)).push(b); (up.get(b) || up.set(b, []).get(b)).push(a);
  }
  const from = `${db}.${FROM}`, to = `${db}.${TO}`, named = /^mv_security_event(_v\d+)?$/;   // every rule of the framework is written by this view (#217)
  const finals = (up.get(to) || []).filter(k => named.test(nodes.get(k).id));
  if (!finals.length || !nodes.has(from)) return { nodes: [], finals: [], functions: [] };
  const after = reach([from], down), before = reach(finals, up);
  const keep = new Set([...before].filter(k => after.has(k)).concat(to));
  // the order of the path: a resource comes after everything it reads (the longest way from the start)
  const depth = new Map(), inside = k => (up.get(k) || []).filter(x => keep.has(x));
  const rank = (k, trail = new Set()) => {
    if (depth.has(k)) return depth.get(k);
    if (trail.has(k)) return 0;   // a loop is not expected; it must not hang the page
    trail.add(k);
    const d = k === from ? 0 : 1 + Math.max(-1, ...inside(k).map(x => rank(x, trail)));
    depth.set(k, d); return d;
  };
  const name = k => nodes.get(k).id, names = list => [...new Set(list.filter(k => keep.has(k)).map(name))].sort();
  const ordered = [...keep].sort((a, b) => rank(a) - rank(b) || name(a).localeCompare(name(b)));
  return {
    finals: finals.map(name).sort(),
    nodes: ordered.map(k => { const n = nodes.get(k); return { id: '`' + (n.db || db) + '`.`' + n.id + '`', name: n.id, kind: KIND(n), reads: names(up.get(k) || []), writes: names(down.get(k) || []) }; }),
    functions: [...calls].map(([f, ks]) => ({ id: '`' + name(f) + '`', name: name(f), kind: KIND(nodes.get(f)), calledBy: names(ks) }))
      .filter(f => f.calledBy.length).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

const ws = workspace => '/' + encodeURIComponent(workspace || 'default');
/** The console's lineage of only these resources, with no console around it: the address of the frame. */
export const embedURL = (workspace, db, ids, theme) =>
  `${ws(workspace)}/console/embed/datalineage?db=${encodeURIComponent(db)}&nodes=${ids.map(encodeURIComponent).join(',')}${theme === 'dark' || theme === 'light' ? '&theme=' + theme : ''}`;
/** The console's lineage page of the whole database, with one resource selected. Only a page that is not in a frame can go there. */
export const consoleLineageURL = (workspace, db, id) => `${ws(workspace)}/console/datalineage?db=${encodeURIComponent(db)}&id=${encodeURIComponent(id)}`;

/**
 * How the tab shows the lineage: 'graph' in a console that has the frame route, 'wait' while a framed
 * page has not heard from the console yet, 'list' in an older console, 'tab' in a tab of its own.
 */
export const lineageMode = ({ framed, capabilities, heard, waited }) =>
  !framed ? 'tab' : (capabilities || []).includes(CAPABILITY) ? 'graph' : heard || waited ? 'list' : 'wait';

const codes = list => list.map(n => `<code>${esc(n)}</code>`).join(', ');
function list(g) {
  const says = n => {
    const view = /view/i.test(n.kind), ins = n.reads.length ? (view ? 'Reads ' : 'Written by ') + codes(n.reads) : 'Every agent writes its events here';
    return ins + (n.writes.length ? (view ? ' · Writes to ' : ' · Read by ') + codes(n.writes) : '');
  };
  const fns = g.functions || [];
  return `<ol class="lin-list">${g.nodes.map(n => `<li><div><code>${esc(n.name)}</code> <span class="mut">${esc(n.kind)}</span></div><div class="quiet">${says(n)}</div></li>`).join('')}</ol>` + (fns.length
    ? `<p class="mut lin-sub">Functions the views of this path call</p><ul class="lin-list lin-fns">${fns.map(f => `<li><div><code>${esc(f.name)}</code> <span class="mut">${esc(f.kind)}</span></div><div class="quiet">Called by ${codes(f.calledBy)}</div></li>`).join('')}</ul>` : '');
}

/**
 * The tab. `lin` is { loading, error, graph } (graph: what ruleLineage returned); `x` is
 * { rule, title, workspace, db, theme, mode }.
 */
export function drawLineage(lin, x) {
  const lead = '<p class="lead">The path of a call for this threat: from the events of every agent, through the streams and views that prepare and check it, to the findings.</p>';
  if (!lin || lin.loading || (x.mode === 'wait' && !lin.error)) return `<section class="card">${lead}<p class="empty">Reading the lineage…</p></section>`;
  if (lin.error) return `<section class="card">${lead}<p class="empty">The lineage could not be read: ${esc(lin.error)}</p><button class="btn" type="button" data-act="lineage">Try again</button></section>`;
  const g = lin.graph;
  if (!g.nodes.length) return `<section class="card">${lead}<p class="empty">The views of this threat were not found in this workspace.</p><button class="btn" type="button" data-act="lineage">Read again</button></section>`;
  const foot = `<p class="mut lin-foot">${g.nodes.length} resources · This threat also reads <a href="#${esc(x.rule)}/definition">your settings</a>, which are not on this path. What each agent sends before the first stream is left out.</p>`;
  if (x.mode === 'graph') return `<section class="card lin">${lead}
    <div class="lin-wrap" tabindex="0" role="group" aria-label="Data lineage of ${esc(x.title)}"><iframe class="lin-frame" title="Data lineage of ${esc(x.title)}" src="${esc(embedURL(x.workspace, x.db, g.nodes.concat(g.functions || []).map(n => n.id), x.theme))}"></iframe></div>${foot}</section>`;
  const final = g.nodes.find(n => n.name === g.finals[0]);
  const why = x.mode === 'tab'
    ? `<p class="mut">The graph is drawn inside the Timeplus console. <a href="${esc(consoleLineageURL(x.workspace, x.db, final.id))}">Open the lineage in the console</a></p>`
    : '<p class="mut">This console is too old to draw the graph here. The same path is listed below.</p>';
  return `<section class="card lin">${lead}${why}${list(g)}${foot}</section>`;
}
