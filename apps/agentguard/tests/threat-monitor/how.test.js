// Unit tests of the "How it works" tab (timeplus-io/apps#136): the query of a view cut, laid out and
// tagged with the steps; the step maps against the ddl of the rules; the content of the four threats;
// the markup of the tab in its states; and the record of the installed queries.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { tokens, selectOf, layout, asText, aliasOf, streamOf, condOf, tagSteps, unmatched, diffLines, consoleURL } from '../../web/threat-monitor/src/sqlsteps.js';
import { SCREENS, THREATS } from '../../web/threat-monitor/src/rules.js';
import { HOW, viewsOf, howState, drawHow, changedTag, shownQuery, queryRows, pillLeft, rich } from '../../web/threat-monitor/src/how.js';
import { viewsSQL, installedSQL, stoppedSQL, stoppedLocalSQL, writtenSQL } from '../../web/threat-monitor/src/queries.js';
import { findingDetail } from '../../web/threat-monitor/src/evidence.js';

const read = f => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
const manifest = read('manifest.yaml'), version = /^version: (.+)$/m.exec(manifest)[1];
const ddlFiles = readdirSync(new URL('../../ddl/', import.meta.url));
/** The ddl of a view as the server gets it, with the database filled in. */
const ddl = view => read('ddl/' + ddlFiles.find(f => f.replace(/^\d+_/, '') === view + '.sql')).replace(/\{\{ \.DB \}\}/g, 'ag');
const stored = read('tests/threat-monitor/fixtures/mv_rule_rp001_v5.stored.sql');   // create_table_query of a running view, as a 3.4 server returned it
const H = (o = {}) => ({ step: 0, ex: 0, playing: false, view: '', show: 'running', ...o });
const ctx = { db: 'ag', workspace: 'default' };
/** What main.js loads about the views of a rule, with every view running its installed query. */
const data = (rule, o = {}) => { const running = Object.fromEntries(viewsOf(rule).map(v => [v, ddl(v)])); return { loaded: true, running, installed: Object.fromEntries(Object.entries(running).map(([v, sql]) => [v, { sql, app_version: version }])), stopped: {}, ...o }; };
const count = (s, re) => (s.match(re) || []).length;

test('the SELECT is cut out of the stored view, whatever the columns before it hold', () => {
  const sel = selectOf(stored);
  assert.match(sel, /^SELECT\s+event_time AS detected_at/);
  assert.equal(sel.includes('CREATE MATERIALIZED VIEW'), false);
  assert.match(sel, /\(sink_kind != ''\) AND \(in_s OR in_m\)$/);
  assert.match(selectOf("CREATE MATERIALIZED VIEW a.b INTO a.c (`x` string DEFAULT 'AS SELECT 1', `as` int) AS\nSELECT 2 AS two FROM a.d"), /^SELECT 2 AS two/, 'a quoted default and a column name are not the cut');
  assert.match(selectOf('CREATE VIEW a.v AS(\nWITH x AS (SELECT 1) SELECT * FROM x)'), /^WITH x AS/);
  assert.equal(selectOf('CREATE STREAM a.b (x int)'), '');
});

test('the layout breaks at SELECT items, FROM, JOIN, WHERE and top-level AND, and loses nothing', () => {
  const sel = selectOf(stored), lines = layout(sel);
  assert.deepEqual(tokens(asText(lines)).map(t => t.t), tokens(sel).map(t => t.t), 'the same tokens in the same order');
  assert.equal(asText(layout(asText(lines))), asText(lines), 'laying out its own output changes nothing');
  assert.deepEqual(lines.slice(0, 3).map(l => [l.indent, l.kind, l.text]), [[0, 'kw', 'SELECT'], [1, 'item', 'event_time AS detected_at,'], [1, 'item', "'rp-001' AS rule_id,"]]);
  const at = t => lines.find(l => l.text.startsWith(t));
  assert.deepEqual([at('FROM ag.agentguard_tool_event').kind, at('FROM ag.agentguard_tool_event').depth], ['from', 5]);
  assert.equal(at('LEFT JOIN ag.agentguard_session_source').kind, 'join');
  assert.equal(at('INNER JOIN').text, 'INNER JOIN ag.agentguard_rule_config_current AS c ON e.rule_key = c.rule_id');
  assert.deepEqual(lines.slice(-2).map(l => [l.indent, l.kind, l.depth, l.text]), [[0, 'where', 0, "WHERE (sink_kind != '')"], [1, 'and', 0, 'AND (in_s OR in_m)']]);
  assert.equal(at(') AS e').kind, 'close');
  // a comma, an AND or a keyword inside brackets or a string never breaks a line
  const odd = layout("SELECT if(a AND b, 'x, FROM y', [1, 2]) AS c, count() OVER (PARTITION BY k ORDER BY t) AS n -- note\nFROM table(db.s) WHERE k IN (SELECT k FROM db.t WHERE z) AND (a OR b) GROUP BY k");
  assert.deepEqual(odd.map(l => l.text), ['SELECT', "if(a AND b, 'x, FROM y', [1, 2]) AS c,", 'count() OVER (PARTITION BY k ORDER BY t) AS n', 'FROM table(db.s)', 'WHERE k IN (', 'SELECT', 'k', 'FROM db.t', 'WHERE z', ')', 'AND (a OR b)', 'GROUP BY k']);
  assert.deepEqual(odd.map(l => l.depth), [0, 0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0]);
});

test('what names a line: its alias, its stream, its condition', () => {
  assert.equal(aliasOf("multi_if(a, 'b', 'c') AS severity,"), 'severity');
  assert.equal(aliasOf('e.* EXCEPT (a, b),'), '');
  assert.equal(aliasOf('agent_id,'), '');
  assert.equal(streamOf('LEFT JOIN ag.agentguard_session_source AS s ON e.session_id = s.session_id'), 'agentguard_session_source');
  assert.equal(streamOf('FROM table(ag.agentguard_installs)'), 'agentguard_installs');
  assert.equal(streamOf('FROM ('), '');
  assert.equal(condOf("WHERE (sink_kind != '')"), "sink_kind != ''");
  assert.equal(condOf('AND (in_s OR in_m)'), 'in_s OR in_m');
  assert.equal(condOf('AND (a) OR (b)'), '(a) OR (b)', 'brackets that do not span the condition stay');
  assert.equal(condOf('WHERE length(reasons) > 0'), 'length(reasons) > 0');
});

test('every name of a step map is in the ddl of its rule, in one step only', () => {
  for (const rule of THREATS) {
    const sc = SCREENS[rule], lines = layout(selectOf(ddl(sc.view)));
    assert.equal(sc.steps.length, 4, rule);
    assert.deepEqual(unmatched(lines, sc.steps), [], `${rule}: a name of the step map is not in ${sc.view}`);
    const tags = tagSteps(lines, sc.steps);
    for (const s of [1, 2, 3, 4, 'result']) assert.ok(tags.includes(s), `${rule}: step ${s} tags a line`);
    for (const kind of ['columns', 'streams', 'where']) { const all = sc.steps.flatMap(s => s[kind]); assert.equal(new Set(all).size, all.length, `${rule}: a ${kind} name is in two steps`); }
  }
  // a rule version that renames a column must fail here, not lose its highlight in silence
  const renamed = layout(selectOf(ddl('mv_rule_rp003_v5')).replace(/ AS tier\b/, ' AS kind'));
  assert.deepEqual(unmatched(renamed, SCREENS['rp-003'].steps), [{ step: 4, kind: 'columns', name: 'tier' }]);
  assert.deepEqual(unmatched(layout("SELECT 1 AS a FROM db.s WHERE (x = 1)"), [{ columns: ['a'], streams: ['s', 't'], where: ['x = 1', 'y'] }]), [{ step: 1, kind: 'streams', name: 't' }, { step: 1, kind: 'where', name: 'y' }]);
});

test('the stored query gets the same steps as the ddl', () => {
  const lines = layout(selectOf(stored)), tags = tagSteps(lines, SCREENS['rp-001'].steps), of = t => tags[lines.findIndex(l => l.text.startsWith(t))];
  assert.equal(of("WHERE (sink_kind != '')"), 1); assert.equal(of('AND (in_s OR in_m)'), 2);
  assert.equal(of('FROM ag.agentguard_tool_event'), 1); assert.equal(of('LEFT JOIN ag.agentguard_session_marked_source'), 2); assert.equal(of('LEFT JOIN ag.agentguard_session_prompt'), 3);
  assert.equal(of('INNER JOIN ag.agentguard_rule_config_current'), 0, 'the settings are no step');
  assert.equal(of('multi_if((l2 OR l3)'), 4); assert.equal(of('p.prompt AS prompt'), 3); assert.equal(of('s.at AS s_at'), 2);
  assert.equal(of('event_time AS detected_at'), 'result'); assert.equal(of('agent_id,'), 'result');
  assert.equal(of("'rp-001' AS rule_key"), 0, 'an item of an inner SELECT that is in no step is untagged');
  const fromDDL = tagSteps(layout(selectOf(ddl('mv_rule_rp001_v5'))), SCREENS['rp-001'].steps);
  assert.deepEqual(tags, fromDDL, 'line for line');
});

test('the difference of two queries, line by line', () => {
  const d = diffLines(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd', 'e']);
  assert.deepEqual(d.map(x => x.type + x.text), [' a', '-b', '+x', ' c', ' d', '+e']);
  assert.deepEqual(diffLines(['a'], ['a']).map(x => x.type), [' ']);
  assert.deepEqual(diffLines([], ['a']).map(x => x.type), ['+']);
});

test('the links into the console, and the reads of the views', () => {
  assert.equal(consoleURL('my ws', "SELECT 'a b' AS x"), "/my%20ws/console/query?sql=SELECT%20'a%20b'%20AS%20x");
  assert.equal(writtenSQL('ag', 'rp-003'), "SELECT detected_at, severity, message, session_id FROM table(ag.agentguard_security_events) WHERE rule_id = 'rp-003' ORDER BY detected_at DESC LIMIT 100");
  assert.equal(viewsSQL('ag', ['mv_a', 'mv_b']), "SELECT name, create_table_query AS sql FROM system.tables WHERE database = 'ag' AND name IN ('mv_a', 'mv_b')");
  assert.match(installedSQL('ag', ['mv_a']), /arg_min\(query, installed_at\) AS sql, arg_min\(app_version, installed_at\) AS app_version FROM table\(ag\.agentguard_view_installed\) WHERE view IN \('mv_a'\) GROUP BY view$/, 'the earliest record of a view counts');
  assert.match(stoppedSQL('ag', ['mv_a']), /FROM system\.v_failed_mat_views WHERE database = 'ag' AND name IN \('mv_a'\)/);
  assert.match(stoppedLocalSQL('ag', ['mv_a']), /FROM system\.local_system_states WHERE database = 'ag' AND dimension = 'materialized_view' AND state_name = 'status' AND state_string_value NOT IN \('Executing', 'Suspended'\) AND name IN \('mv_a'\)/, 'a view another node runs is not called stopped');
  for (const f of [viewsSQL, installedSQL, stoppedSQL, stoppedLocalSQL]) assert.throws(() => f('ag', ["x' OR 1"]), /bad name/);
  for (const rule of THREATS) assert.ok(consoleURL('default', selectOf(ddl(SCREENS[rule].view))).length < 16000, `${rule}: the Run link stays a URL a browser takes`);
});

test('the content: four steps, honest limits, two examples, and settings that exist', () => {
  for (const rule of THREATS) {
    const w = HOW[rule], sc = SCREENS[rule], titles = Object.values(sc.settings).flat().map(s => s.title);
    assert.equal(w.steps.length, 4); assert.ok(w.limits.length >= 3 && w.limits.length <= 4);
    assert.equal(w.views[0][0], sc.view, 'the rule view is first');
    for (const [v] of w.views) { assert.ok(manifest.includes(`name: ${v}\n`), `${v} is installed`); assert.ok(ddl(v).includes('MATERIALIZED VIEW'), v); }
    assert.equal(w.examples.length, 2); assert.equal(w.examples[0].stop, 4, 'the first example ends as a finding');
    for (const ex of w.examples) {
      assert.equal(ex.panels.length, ex.stop + 1, `${rule} ${ex.label}: one panel per step it reaches`);
      ex.panels.forEach((p, k) => {
        assert.ok(p.facts || p.checks); assert.equal(p.out.length, 3);
        assert.equal(p.out[0] === 'stop', ex.stop < 4 && k === ex.stop, 'only the last panel of a stopped example says stop');
        for (const name of p.control || []) assert.ok(titles.includes(name), `${rule}: there is no settings section "${name}"`);
      });
    }
    // plain words: no rule id, no level or tier code
    assert.equal(/rp-?00\d|\bL[123]\b|\btier\b|mv_|agentguard_/i.test([w.says, ...w.limits, ...w.steps.flatMap(s => [s.name, s.miss, s.chip, s.question, s.text])].join(' ')), false, rule);
  }
  assert.equal(pillLeft(0), 'calc(10% + -8px)'); assert.equal(pillLeft(4), 'calc(90% + 8px)');
  assert.equal(rich(['<a>', { code: '<b>' }, { b: '&' }, { chips: [['x', 'hot'], ['y', 'cut'], ['<z>', '']] }]).includes('<a>'), false, 'content is escaped');
});

test('the tab: three parts in order, one step selected in all three, real buttons', () => {
  for (const rule of THREATS) {
    for (const step of [0, 1, 2, 3, 4]) {
      const html = drawHow(rule, H({ step }), data(rule), ctx);
      const order = ['id="hw-words"', 'id="hw-follow"', 'id="hw-query"'].map(x => html.indexOf(x));
      assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2], 'plain words, then the diagram, then the query');
      const current = [...html.matchAll(/<button type="button" class="([a-z-]+)[^"]*"[^>]*data-act="step" data-n="(\d)"[^>]*aria-current="step"/g)];
      assert.ok(current.every(m => Number(m[2]) === step), 'only the selected step is current');
      assert.deepEqual([...new Set(current.map(m => m[1]))].sort(), step === 4 ? ['node', 'sqlnum'] : ['hw-step', 'node', 'sqlnum'], `${rule} step ${step}: current in the text, the diagram and the query`);
      assert.ok(count(html, /class="sqlrow st on"/g) > 0, 'its lines of the query are highlighted');
    }
    const html = drawHow(rule, H(), data(rule), ctx);
    assert.equal(count(html, /<button type="button" class="hw-step/g), 4); assert.equal(count(html, /<button type="button" class="node/g), 5);
    assert.equal(count(html, /data-act="example"/g), 2); assert.match(html, /aria-pressed="true" data-act="example" data-n="0"/);
    assert.equal(/<(div|span|li|a)[^>]*data-act="(step|example|play|show)"/.test(html), false, 'what can be pressed is a button');
    assert.match(html, /data-act="play"[^>]*>.*?<span>Play<\/span>/s);
    assert.match(html, new RegExp(`href="/default/console/query\\?sql=SELECT%0A`), 'Run in SQL console sends the SELECT');
    assert.match(html, /target="_blank" rel="noopener" href="\/default\/console\/query\?sql=SELECT%20detected_at[^"]*rule_id%20%3D%20&#39;rp-00\d&#39;/);
    assert.match(html, /<span class="hw-status">Running<\/span>/);
    assert.equal(/rp-00\d\b(?!\/)/.test(html.slice(0, html.indexOf('id="hw-query"')).replace(/#rp-00\d/g, '')), false, 'no rule id in the words or the diagram');
  }
  assert.equal(count(drawHow('rp-003', H(), data('rp-003'), ctx), /data-how="view"/g), 0, 'one view: nothing to pick');
  assert.match(drawHow('rp-001', H(), data('rp-001'), ctx), /<select data-how="view"[^>]*><option value="mv_rule_rp001_v5" selected>mv_rule_rp001_v5 · the rule<\/option><option value="mv_outside_content_v2">/);
  const feeder = drawHow('rp-001', H({ view: 'mv_session_source_v2' }), data('rp-001'), ctx);
  assert.equal(count(feeder, /class="sqlnum"/g), 0, 'a view that feeds the rule has no step numbers');
  assert.match(feeder, /FROM ag\.agentguard_outside_content/);
  assert.match(drawHow('rp-001', H(), { loaded: false }, ctx), /Reading the query/);
});

test('following an example: the pill, Play, and where an example stops', () => {
  const at = (rule, o) => drawHow(rule, H(o), data(rule), ctx);
  assert.match(at('rp-001', { step: 2 }), /class="tok" data-left="calc\(50% \+ 0px\)" style="left:calc\(50% \+ 0px\)"><i><\/i><code>curl … \| sh<\/code>/);
  assert.match(at('rp-001', { step: 1 }), /Step 2 of 4 · Did the session read outside content shortly before\?/);
  assert.match(at('rp-001', { step: 1 }), /<code>agentguard_session_source<\/code><code>agentguard_session_marked_source<\/code>/, 'a step reads the streams of its step map');
  assert.match(at('rp-001', { step: 1 }), /<a href="#rp-001\/settings">Settings: Outside content, Trusted sources and Signals<\/a>/);
  assert.match(at('rp-001', { step: 4 }), /Result · What is written.*<a href="#rp-001\/findings">Open it in Findings<\/a>/s);
  // rp-002's second example stops at step 2: later nodes are dimmed, the pill is gray and stays there
  const stopped = at('rp-002', { ex: 1, step: 1 });
  assert.match(stopped, /class="tok halted" data-left="calc\(30% \+ -4px\)"/); assert.match(stopped, /No secret/);
  assert.equal(count(stopped, /class="node dim/g), 3); assert.match(stopped, /<span>Play again<\/span>/);
  const beyond = at('rp-002', { ex: 1, step: 3 });
  assert.match(beyond, /class="tok halted" data-left="calc\(30% \+ -4px\)"/, 'the pill does not pass the step the example stops at');
  assert.match(beyond, /This example stops at step 2, so it never reaches this step\./);
  assert.match(beyond, /data-act="example" data-n="0" data-step="3"/, 'and offers the example that does');
  assert.match(beyond, /class="hw-step on"[^>]*data-n="3"/, 'the step picked in the text stays selected');
  assert.match(at('rp-001', { playing: true, step: 1 }), /<span>Pause<\/span>/);
  assert.match(at('rp-001', { step: 4 }), /<span>Play again<\/span>/);
});

test('a view that was changed by hand hides the explanation and shows what differs', () => {
  const d = data('rp-001'), view = 'mv_rule_rp001_v5';
  d.running[view] = d.running[view].replace("'critical', l2 OR l3, 'warning', 'info') AS severity", "'warning', 'info') AS severity").replace("WHERE sink_kind != '' AND (in_s OR in_m)", "WHERE sink_kind != '' AND (in_s OR in_m) AND agent_id != 'ci-runner-02'");
  assert.notEqual(d.running[view], d.installed[view].sql);
  const st = howState('rp-001', d);
  assert.equal(st.changed.name, view); assert.equal(st.missing, null);
  assert.match(changedTag(st), /Query changed/); assert.equal(changedTag(howState('rp-001', data('rp-001'))), '');
  const html = drawHow('rp-001', H({ step: 2 }), d, ctx);
  assert.equal(/id="hw-words"|id="hw-follow"/.test(html), false, 'the words and the diagram are hidden');
  assert.match(html, /The explanation is hidden because this query was changed/);
  assert.match(html, new RegExp(`<dt>View</dt><dd><code>${view}</code></dd></div><div><dt>Recorded by</dt><dd>AgentGuard ${version.replace(/\./g, '\\.')}</dd></div><div><dt>Differs in</dt><dd>2 lines</dd>`));
  assert.equal(count(html, /class="sqlrow del"/g), 1, "the severity line as installed"); assert.equal(count(html, /class="sqlrow add"/g), 2, "the severity line as it runs, and the added condition");
  assert.match(html, /class="sqlrow add"><span class="g"><span class="pm" aria-label="Added">\+<\/span><\/span><span class="c"[^>]*>AND agent_id != &#39;ci-runner-02&#39;/);
  assert.equal(count(html, /class="sqlnum"/g), 0, 'no step numbers');
  assert.match(html, /aria-pressed="true" data-act="show" data-v="running"/);
  assert.match(html, /query\?sql=[^"]*ci-runner-02/, 'Run in SQL console runs the running query');
  const inst = drawHow('rp-001', H({ show: 'installed' }), d, ctx);
  assert.equal(count(inst, /class="sqlrow (del|add)"/g), 0); assert.match(inst, /aria-pressed="true" data-act="show" data-v="installed"/);
  assert.equal(shownQuery('rp-001', H(), d).includes('ci-runner-02'), true); assert.equal(shownQuery('rp-001', H({ show: 'installed' }), d).includes('ci-runner-02'), false);
  // a changed view that feeds the rule hides the explanation too, and is the one shown
  const f = data('rp-001'); f.running.mv_session_source_v2 += ' WHERE 1';
  const fed = drawHow('rp-001', H(), f, ctx);
  assert.match(fed, /<option value="mv_session_source_v2" selected>[^<]* · changed<\/option>/); assert.equal(/id="hw-words"/.test(fed), false);
  // no record of the installed query: nothing to compare, so nothing is called changed
  assert.equal(howState('rp-001', { ...d, installed: {} }).changed, null);
  assert.equal(queryRows('rp-001', howState('rp-001', data('rp-001')).views[0], 'running', true).differ, 0);
});

test('a view that is missing or stopped is said plainly', () => {
  const gone = data('rp-003'); delete gone.running.mv_rule_rp003_v5;
  const html = drawHow('rp-003', H(), gone, ctx);
  assert.match(html, /This detection is not running/); assert.match(html, /The view <code>mv_rule_rp003_v5<\/code> does not exist/);
  assert.equal(/id="hw-words"|Run in SQL console<\/span>/.test(html), false);
  assert.match(html, /<span class="hw-status off">Not found<\/span>/); assert.match(html, /FROM ag\.agentguard_tool_event/, 'the installed query is shown when it is known');
  assert.match(drawHow('rp-003', H(), { loaded: true, running: {}, installed: {}, stopped: {} }, ctx), /The query of this view is not known/);
  const halted = data('rp-003', { stopped: { mv_rule_rp003_v5: 'Paused' } });
  const h2 = drawHow('rp-003', H(), halted, ctx);
  assert.match(h2, /reports the state “Paused”/); assert.match(h2, /<span class="hw-status off">Not running \(Paused\)<\/span>/); assert.match(h2, /id="hw-words"/, 'its explanation still holds');
});

test('the installed queries are recorded last, once per view, by this version', () => {
  const files = [...manifest.slice(0, manifest.indexOf('\ndashboards:')).matchAll(/- file: (ddl\/\S+)/g)].map(m => m[1]);
  assert.equal(files[files.length - 1], 'ddl/173_record_view_installed.sql', 'it has to run after every view is created');
  assert.ok(manifest.includes('name: agentguard_view_installed\n'));
  const rec = read('ddl/173_record_view_installed.sql');
  assert.match(rec, new RegExp(`SELECT name, '${version.replace(/\./g, '\\.')}', create_table_query`), 'the version it records is the version of the manifest');
  assert.match(rec, /engine = 'MaterializedView'\s+AND NOT has\(\(SELECT group_array\(view\) FROM table\(\{\{ \.DB \}\}\.agentguard_view_installed\)\), name\)/, 'a view that has a record is skipped');
  assert.equal(count(rec.replace(/^--.*$/gm, ''), /;/g), 0, 'one statement');
  assert.equal(/NOT IN \(SELECT/.test(rec.replace(/^--.*$/gm, '')), false, 'the server refuses NOT IN (subquery) here');
  assert.match(read('ddl/172_agentguard_view_installed.sql'), /CREATE MUTABLE STREAM IF NOT EXISTS[\s\S]*PRIMARY KEY \(view, installed_at\)/);
});

test('the page: the fourth tab, its links, and motion only when asked for', () => {
  const main = read('web/threat-monitor/src/main.js'), html = read('web/threat-monitor/index.html');
  assert.match(main, /\['settings', 'Settings'\], \['how', 'How it works'\]\]/);
  assert.match(main, /\(findings\|observed\|settings\|how\|/, 'the route #<rule>/how');
  assert.equal(/Rule query \(read only\)/.test(main), false, 'the raw query left Settings');
  assert.match(main, /The query itself never changes\. <a href="#\$\{state\.page\}\/how">See the query in How it works<\/a>/);
  assert.match(main, /STEP_MS = 2400/);
  assert.equal(/togglePlay\(\)/.test(main.replace(/function togglePlay\(\)/, '').replace(/act === 'play'\) togglePlay\(\)/, '')), false, 'Play starts on a press and nowhere else');
  assert.match(html, /\.tok\{[^}]*transition:left \.45s/); assert.match(html, /@media \(prefers-reduced-motion:reduce\)\{\.tok\{transition:none\}\}/);
  assert.match(html, /\.hw-scroll\{overflow-x:auto\}\.hw-dg\{min-width:880px/, 'a narrow page scrolls the diagram inside its card');
  const e = { rule_id: 'rp-004', session_id: 's', event_id: 'ab', ts: 1, severity: 'warning' };
  assert.match(findingDetail(e, { loading: false, items: [], note: '', raw: {} }, 'k', { why: { signals: ['x'], setting: '' }, status: null, exception: null, search: '', when: () => '' }), /<a href="#rp-004\/how">See how it was detected, step by step<\/a>/);
});
