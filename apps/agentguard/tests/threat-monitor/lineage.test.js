// Unit tests of the "Lineage" tab (timeplus-io/apps#153, functions: #155): which resources belong to a threat, worked
// out from a topology response of a workspace and from the ddl files of the manifest; the address of
// the console's lineage frame; and the markup of the tab in its states.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FROM, TO, CAPABILITY, ruleLineage, embedURL, consoleLineageURL, lineageMode, drawLineage } from '../../web/threat-monitor/src/lineage.js';
import { THREATS, SCREENS } from '../../web/threat-monitor/src/rules.js';

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
// GET …/topology?db=ag&extraResources=udf of a workspace with AgentGuard 0.23.0, cut down to what the page reads (id, db,
// name, type, engine) and to the app's own functions: the response has every function of the workspace, used or not.
const topology = JSON.parse(read('tests/threat-monitor/fixtures/topology.json'));
const names = g => g.nodes.map(n => n.name), fns = g => g.functions.map(f => f.name);

/** The topology the ddl files of the manifest would give: a view reads every stream or view its query names, writes to its INTO, and has an edge from every function it calls. */
function fromManifest() {
  const res = [...read('manifest.yaml').matchAll(/- file: (ddl\/\S+)\n\s+type: (\w+)\n\s+name: (\S+)/g)].map(m => ({ file: m[1], type: m[2], name: m[3] }));
  const TYPE = { stream: 'Stream', mutable_stream: 'Stream', materialized_view: 'MaterializedView', view: 'View' };
  const nodes = res.filter(r => TYPE[r.type]).map(r => ({ id: r.name, db: 'ag', name: r.name, type: TYPE[r.type], properties: r.type === 'mutable_stream' ? { engine: 'MutableStream' } : {} }));
  const known = new Set(nodes.map(n => n.id)), edges = [], udfs = res.filter(r => r.type === 'udf').map(r => r.name);
  nodes.push(...udfs.map(id => ({ id, db: '', name: id, type: 'udf', properties: { type: 'javascript' } })));
  for (const r of res.filter(r => /view$/.test(r.type))) {
    const sql = read(r.file).split('\n').filter(l => !l.trim().startsWith('--')).join('\n');
    const into = (/\bINTO \{\{ \.DB \}\}\.(\w+)/.exec(sql) || [])[1];
    for (const m of sql.matchAll(/\{\{ \.DB \}\}\.(\w+)/g)) if (known.has(m[1]) && m[1] !== r.name && m[1] !== into) edges.push({ source: 'ag.' + m[1], target: 'ag.' + r.name });
    if (into) edges.push({ source: 'ag.' + r.name, target: 'ag.' + into });
    for (const f of udfs) if (new RegExp(`\\b${f}\\s*\\(`).test(sql)) edges.push({ source: f, target: r.name });
  }
  return { nodes, edges, views: res.filter(r => r.type === 'materialized_view').map(r => r.name) };
}

test('the resources of each threat, from the topology of a workspace', () => {
  const want = { 'rp-001': [15, ['mv_rule_rp001_v6']], 'rp-002': [8, ['mv_rule_rp002_msg_v6', 'mv_rule_rp002_v7']], 'rp-003': [7, ['mv_rule_rp003_v7']], 'rp-004': [17, ['mv_rule_rp004_v5']] };
  for (const rule of THREATS) {
    const g = ruleLineage(topology, 'ag', rule);
    assert.equal(g.nodes.length, want[rule][0], rule);
    assert.deepEqual(g.finals, want[rule][1], rule);
    assert.equal(names(g)[0], FROM, 'the path starts at the events of every agent');
    assert.equal(names(g).at(-1), TO, 'and ends at the findings');
    // nothing that only the other threats use, nothing before the first stream, and no settings
    for (const n of names(g)) assert.ok(!/^mv_cim_|rule_config|pkg_malicious|hook_events/.test(n) && (!/^mv_rule_/.test(n) || g.finals.includes(n)), `${rule}: ${n}`);
    // in the order of the path: a resource comes after everything it reads
    g.nodes.forEach((n, i) => n.reads.forEach(r => assert.ok(names(g).indexOf(r) < i, `${rule}: ${n.name} is listed before ${r}`)));
  }
  assert.deepEqual(names(ruleLineage(topology, 'ag', 'rp-002')), [FROM, 'mv_rule_rp002_msg_v6', 'mv_session_prompt_v2', 'agentguard_session_prompt', 'mv_tool_event_v4', 'agentguard_tool_event', 'mv_rule_rp002_v7', TO]);
  assert.ok(names(ruleLineage(topology, 'ag', 'rp-004')).includes('agentguard_installs') && !names(ruleLineage(topology, 'ag', 'rp-001')).includes('agentguard_installs'));
});

test('the functions the views of each threat call (#155)', () => {
  const want = {
    'rp-001': ['ag_actions', 'ag_download_run', 'ag_find_in', 'ag_glob_find', 'ag_match_any', 'ag_tool_extract_v2', 'ag_without_matches'],
    'rp-002': ['ag_actions', 'ag_dlp_scan_v2', 'ag_glob_find', 'ag_match_any', 'ag_sends', 'ag_tool_extract_v2'],
    'rp-003': ['ag_actions', 'ag_download_run', 'ag_find_in', 'ag_glob_find', 'ag_tool_extract_v2', 'ag_without_matches'],
    'rp-004': ['ag_actions', 'ag_find_in', 'ag_glob_find', 'ag_installs_v2', 'ag_match_any', 'ag_tool_extract_v2', 'ag_without_matches'],
  };
  assert.ok(topology.nodes.some(n => n.id === 'ag_dlp_jwt_check' && n.type === 'udf'), 'the fixture has a function that nothing uses');
  for (const rule of THREATS) {
    const g = ruleLineage(topology, 'ag', rule);
    assert.deepEqual(fns(g), want[rule], rule);
    assert.ok(names(g).every(n => !/^ag_/.test(n)) && g.nodes.every(n => n.kind !== 'Function'), `${rule}: a function is not a step of the path`);
    for (const f of g.functions) {
      assert.equal(f.id, '`' + f.name + '`', 'a function belongs to the workspace: its id has no database part');
      assert.equal(f.kind, 'Function');
      assert.ok(f.calledBy.length && f.calledBy.every(v => names(g).includes(v)), `${rule}: ${f.name} is joined to the path`);
    }
  }
  assert.deepEqual(ruleLineage(topology, 'ag', 'rp-002').functions.find(f => f.name === 'ag_dlp_scan_v2').calledBy, ['mv_rule_rp002_msg_v6', 'mv_rule_rp002_v7']);
  // a topology read without extraResources=udf has no function: the path is the same and nothing is added
  const plain = { nodes: topology.nodes.filter(n => n.type !== 'udf'), edges: topology.edges };
  for (const rule of THREATS) {
    assert.deepEqual(ruleLineage(plain, 'ag', rule).functions, []);
    assert.deepEqual(ruleLineage(plain, 'ag', rule).nodes, ruleLineage(topology, 'ag', rule).nodes);
  }
});

test('ids and kinds are the ones the console uses', () => {
  const g = ruleLineage(topology, 'ag', 'rp-003'), by = Object.fromEntries(g.nodes.map(n => [n.name, n]));
  assert.equal(by[FROM].id, '`ag`.`agentguard_cim_event`');
  assert.equal(by[FROM].kind, 'Stream');
  assert.equal(by.agentguard_session_prompt.kind, 'Mutable stream', 'a mutable stream has the type Stream and the engine MutableStream');
  assert.equal(by.mv_rule_rp003_v7.kind, 'Materialized view');
  assert.deepEqual(by.mv_rule_rp003_v7.reads, ['agentguard_session_prompt', 'agentguard_tool_event']);
  assert.deepEqual(by.mv_rule_rp003_v7.writes, [TO]);
});

test('the forms of an id in the topology: a bare node id, db.name in an edge, a bare name in an edge of a function', () => {
  const t = { nodes: [FROM, 'mv_rule_rp001_v9', TO, 'ag_fn', 'ag_idle', 'other'].map(id => ({ id, db: id.startsWith('ag_') ? '' : 'mydb', name: id, type: id.startsWith('mv_') ? 'MaterializedView' : id.startsWith('ag_') ? 'udf' : 'Stream', properties: {} })),
    edges: [{ source: 'mydb.' + FROM, target: 'mydb.mv_rule_rp001_v9' }, { source: 'mydb.mv_rule_rp001_v9', target: 'mydb.' + TO }, { source: 'ag_fn', target: 'mv_rule_rp001_v9' }, { source: 'ag_idle', target: 'ag_fn' }, { source: 'default.other', target: 'mydb.mv_rule_rp001_v9' }] };
  const g = ruleLineage(t, 'mydb', 'rp-001');
  assert.deepEqual(names(g), [FROM, 'mv_rule_rp001_v9', TO], 'a new version of the rule view is found with no change to the page');
  assert.equal(g.nodes[1].id, '`mydb`.`mv_rule_rp001_v9`');
  assert.deepEqual(g.functions, [{ id: '`ag_fn`', name: 'ag_fn', kind: 'Function', calledBy: ['mv_rule_rp001_v9'] }], 'the function with an edge to the path, not the one that only another function names');
  assert.deepEqual(ruleLineage(t, 'mydb', 'rp-002'), { nodes: [], finals: [], functions: [] }, 'a threat whose views are not there');
  assert.deepEqual(ruleLineage({ nodes: t.nodes.slice(1), edges: t.edges }, 'mydb', 'rp-001').nodes, [], 'no first stream');
  for (const empty of [null, {}, { nodes: [] }]) assert.deepEqual(ruleLineage(empty, 'ag', 'rp-001').nodes, []);
  // a loop must not hang the page
  const loop = { nodes: t.nodes, edges: [...t.edges, { source: 'mydb.' + TO, target: 'mydb.' + FROM }] };
  assert.equal(ruleLineage(loop, 'mydb', 'rp-001').nodes.length, 3);
});

test('the ddl files of the manifest give the same resources as the workspace', () => {
  const t = fromManifest(), finals = [];
  for (const rule of THREATS) {
    const g = ruleLineage(t, 'ag', rule);
    assert.ok(g.nodes.length >= 3 && names(g)[0] === FROM && names(g).at(-1) === TO, `${rule}: no path from ${FROM} to ${TO} in the ddl`);
    assert.deepEqual(names(g).sort(), names(ruleLineage(topology, 'ag', rule)).sort(), `${rule}: the ddl and tests/threat-monitor/fixtures/topology.json differ. After a change of the views, read the fixture again from a workspace that has them.`);
    assert.deepEqual(fns(g), fns(ruleLineage(topology, 'ag', rule)), `${rule}: the functions its views call in the ddl and in the fixture differ`);
    finals.push(...g.finals);
  }
  // a rule view that does not write to the findings, or that reads nothing that comes from the agents' events, would be in no lineage
  assert.deepEqual(t.views.filter(v => /^mv_rule_/.test(v)).sort(), finals.sort());
});

test('the address of the frame, and of the console page', () => {
  const g2 = ruleLineage(topology, 'ag', 'rp-002'), ids = g2.nodes.concat(g2.functions).map(n => n.id);
  const url = embedURL('default', 'ag', ids, 'dark');
  assert.ok(url.startsWith('/default/console/embed/datalineage?db=ag&nodes=%60ag%60.%60agentguard_cim_event%60,%60ag%60.%60mv_rule_rp002_msg_v6%60,') && url.endsWith('&theme=dark'), url);
  // as the console reads it: split on ',' as written, then decode each id
  assert.deepEqual(/[?&]nodes=([^&]*)/.exec(url)[1].split(',').map(decodeURIComponent), ids);
  assert.ok(url.includes(',%60ag_dlp_scan_v2%60,') && !url.includes('%60ag%60.%60ag_'), 'a function is named without the database');
  assert.ok(!embedURL('my ws', 'ag', ids, 'blue').includes('theme') && embedURL('my ws', 'ag', ids).startsWith('/my%20ws/console/'));
  assert.equal(consoleLineageURL('default', 'ag', '`ag`.`mv_rule_rp003_v7`'), '/default/console/datalineage?db=ag&id=%60ag%60.%60mv_rule_rp003_v7%60');
});

test('how the tab shows the lineage', () => {
  assert.equal(CAPABILITY, 'lineage-embed');
  assert.equal(lineageMode({ framed: true, capabilities: ['tabby-open', 'lineage-embed'], heard: true }), 'graph');
  assert.equal(lineageMode({ framed: true, capabilities: [], heard: false, waited: false }), 'wait', 'the console has not said yet what it can do');
  assert.equal(lineageMode({ framed: true, capabilities: ['tabby-open'], heard: true }), 'list', 'a console without the route');
  assert.equal(lineageMode({ framed: true, capabilities: [], heard: false, waited: true }), 'list', 'a console that never answers');
  assert.equal(lineageMode({ framed: false, capabilities: ['lineage-embed'], heard: true }), 'tab', 'no console around the page');
});

test('the markup of the tab', () => {
  const x = mode => ({ rule: 'rp-003', title: SCREENS['rp-003'].nav, workspace: 'default', db: 'ag', theme: 'light', mode });
  const graph = ruleLineage(topology, 'ag', 'rp-003');
  for (const lin of [null, { loading: true }]) assert.match(drawLineage(lin, x('graph')), /Reading the lineage/);
  assert.match(drawLineage({ graph }, x('wait')), /Reading the lineage/);
  const failed = drawLineage({ error: '502 Bad <Gateway>' }, x('wait'));
  assert.ok(failed.includes('502 Bad &lt;Gateway&gt;') && failed.includes('data-act="lineage"') && !failed.includes('<iframe'));
  assert.match(drawLineage({ graph: { nodes: [], finals: [] } }, x('graph')), /were not found in this workspace/);

  const framed = drawLineage({ graph }, x('graph'));
  assert.equal((framed.match(/<iframe /g) || []).length, 1);
  assert.ok(framed.includes('src="/default/console/embed/datalineage?db=ag&amp;nodes=%60ag%60.%60agentguard_cim_event%60,') && framed.includes('&amp;theme=light"'));
  assert.ok(framed.includes(',%60ag%60.%60agentguard_security_events%60,%60ag_actions%60,%60ag_download_run%60,%60ag_find_in%60,%60ag_glob_find%60,%60ag_tool_extract_v2%60,%60ag_without_matches%60&amp;theme'), 'the functions follow the path in the frame address');
  assert.ok(!/function/i.test(framed.replace(/src="[^"]*"/, '')), 'an older console draws no function, so the text around the frame does not speak of them');
  assert.ok(framed.includes('title="Data lineage of Dangerous commands"') && framed.includes('7 resources') && framed.includes('href="#rp-003/settings"'));
  assert.ok(!framed.includes('lin-list') && !framed.includes('<code>'), 'the graph names the resources; the page does not repeat them');
  assert.equal(drawLineage({ graph }, x('graph')), framed, 'the same markup again, so a refresh of the page leaves the frame alone');

  const old = drawLineage({ graph }, x('list')), tab = drawLineage({ graph }, x('tab'));
  for (const html of [old, tab]) {
    assert.ok(!html.includes('<iframe'));
    assert.equal((html.match(/<li>/g) || []).length, 7 + 6, 'the seven steps of the path, then the six functions');
    assert.ok(html.includes('7 resources') && html.indexOf('</ol>') < html.indexOf('Functions the views of this path call'));
    assert.ok(html.includes('<li><div><code>ag_find_in</code> <span class="mut">Function</span></div><div class="quiet">Called by <code>mv_rule_rp003_v7</code></div></li>'));
    // a resource is named in a code box only (#150)
    assert.ok(!html.replace(/<code>[^<]*<\/code>/g, '').replace(/href="[^"]*"/g, '').match(/agentguard_|mv_|ag_/), 'a name outside a code box');
  }
  assert.match(old, /too old to draw the graph/);
  assert.ok(!drawLineage({ graph: { ...graph, functions: [] } }, x('list')).includes('lin-fns'), 'no heading for functions when there is none');
  assert.ok(old.indexOf('<code>agentguard_cim_event</code>') < old.indexOf('<code>mv_rule_rp003_v7</code> <span'));
  assert.ok(old.includes('Written by <code>mv_session_prompt_v2</code> · Read by <code>mv_rule_rp003_v7</code>') && old.includes('Reads <code>agentguard_session_prompt</code>, <code>agentguard_tool_event</code> · Writes to <code>agentguard_security_events</code>'));
  assert.ok(tab.includes('href="/default/console/datalineage?db=ag&amp;id=%60ag%60.%60mv_rule_rp003_v7%60"') && !old.includes('console/datalineage'), 'only a page that is not in a frame can leave for the console');
});

test('the page: a fifth tab, one read of the topology, and no list of streams kept', () => {
  const main = read('web/threat-monitor/src/main.js'), lineage = read('web/threat-monitor/src/lineage.js');
  assert.ok(main.includes("['lineage', 'Lineage']") && /\(findings\|observed\|settings\|how\|lineage\|/.test(main));
  assert.equal((main.match(/api\/v1beta2\/topology/g) || []).length, 1);
  assert.ok(/api\/v1beta2\/topology\?db=\$\{[^}]+\}&extraResources=udf`/.test(main), 'without extraResources=udf the topology has no function');
  assert.ok(/state\.tab === 'lineage' && !\(state\.lineage/.test(main), 'read when the tab opens, not on the timer');
  // the page names the two ends and nothing between them
  assert.deepEqual([...new Set(lineage.replace(/^\s*\/\/.*$/gm, '').match(/\b(agentguard_\w+|mv_\w+)/g))].sort(), ['agentguard_cim_event', 'agentguard_security_events', 'mv_rule_']);
  assert.equal(lineage.replace(/^\s*\/\/.*$/gm, '').match(/\bag_\w+/), null, 'and no function by name');
});
