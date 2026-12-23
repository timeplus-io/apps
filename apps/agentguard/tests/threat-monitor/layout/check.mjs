// Layout check of the Threat Monitoring page in a browser (timeplus-io/apps#142): `make test-layout`.
// The page is served by the stand-in console (stub.mjs) with long sample values, and looked at in
// windows 1,024, 1,280 and 1,440px wide: the start page, every tab of every rule (a rule's Settings tab is its rows,
// edited as on Settings › Rules, #198), the pages of the rule framework with Call and Run open (#212), as loaded and with a
// row open.
//
// One rule holds on every screen: inside the main column nothing scrolls sideways except a code
// box, and only the page scrolls up and down. Then the measures of the issue: one line per Observed
// row, a finding's sentence that keeps most of its row.
//
// The Lineage tab (timeplus-io/apps#153) is looked at in its three forms: as a list in a tab of its own and
// in a console that has no lineage route, and as the console's lineage in a frame, which is the one
// thing in the main column that may scroll sideways (the console's page is never narrower than 1,000px).
//
// Needs Playwright with Chromium (`npm install` here, then `npx playwright install chromium`).
import assert from 'node:assert/strict';
import { answer, start, PAGE, FRAME } from './stub.mjs';
import { TRIAL } from '../fixtures/server.mjs';

let chromium;
try { ({ chromium } = await import('playwright')); }
catch { console.error('Playwright is not installed: run `npm install` in apps/agentguard, then `npx playwright install chromium`.'); process.exit(2); }

const WIDTHS = [1024, 1280, 1440];
const SCREENS = ['attention', ...['rp-001', 'rp-002', 'rp-003', 'rp-004'].flatMap(r => ['findings', 'observed', 'settings'].map(t => `${r}/${t}`)), ...['test', 'actions', 'patterns', 'rules'].map(p => 'settings/' + p), 'settings/actions/call', 'settings/actions/run'];   // the framework's pages (#198); how a call is read, on Call and Run (#212)

// 760: the narrow layout of the framework's pages (#217), whose columns stack
const NARROW = 760, SETTINGS = ['settings/test', 'settings/actions', 'settings/patterns', 'settings/rules'];
// how many rows of agentguard_vocab the page got, for the count of the Actions page
const STORED = answer('FROM table(ag.agentguard_vocab)').length;

// Runs in the page. Code boxes may scroll: a <pre>, the query of How it works, and what is inside one.
const measure = () => {
  const main = document.querySelector('main'), codeBox = el => el.closest('pre, .sqlb');
  const name = el => el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : '');
  const wide = [], tall = [];
  for (const el of main.querySelectorAll('*')) {
    if (codeBox(el)) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'inline' || cs.display === 'none' || cs.position === 'absolute') continue;
    // an element that clips (a value cut with an ellipsis) does not scroll; one that shows or scrolls its overflow does
    if (!['hidden', 'clip'].includes(cs.overflowX) && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) wide.push(`${name(el)} ${el.scrollWidth} > ${el.clientWidth}`);
    if (['auto', 'scroll'].includes(cs.overflowY) && el.scrollHeight > el.clientHeight + 1) tall.push(`${name(el)} ${el.scrollHeight} > ${el.clientHeight}`);
    const r = el.getBoundingClientRect(), m = main.getBoundingClientRect();
    if (r.width > 0 && r.right > m.right + 1 && !el.closest('.sr')) wide.push(`${name(el)} ends ${Math.round(r.right - m.right)}px right of the main column`);
  }
  const rows = sel => [...main.querySelectorAll(sel)].map(e => e.getBoundingClientRect());
  const findings = [...main.querySelectorAll('tr.pick:not(.open)')].map(tr => ({ h: tr.getBoundingClientRect().height, share: tr.querySelector('.say').getBoundingClientRect().width / tr.getBoundingClientRect().width }));
  return { page: [document.documentElement.scrollWidth, window.innerWidth], main: Math.round(main.getBoundingClientRect().width), wide: [...new Set(wide)].slice(0, 8), tall,
    observed: rows('.orow.pick:not(.open)').map(r => r.height), findings };
};

const server = await start(), browser = await chromium.launch(), bad = [];
let screens = 0;
try {
  await Promise.all([NARROW, ...WIDTHS].map(async width => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    for (const screen of width === NARROW ? SETTINGS : SCREENS) {
      await page.goto(server.url + PAGE + '#' + screen); await page.reload();
      await page.waitForFunction(() => document.querySelector('#conn-t').textContent.startsWith('Updated'));
      await page.waitForSelector(screen === 'settings/rules' || /^rp-\d+\/settings$/.test(screen) ? '.fwrule' : /^settings\/actions\/./.test(screen) ? '.fwitem.open .fwlay' : screen === 'settings/test' ? '.fwcalls' : screen.startsWith('settings/') ? '.fwitem' : screen.endsWith('/observed') ? '.orow.pick' : 'tr.pick');
      await page.waitForLoadState('networkidle');
      const states = [['as loaded', async () => {}]];
      if (screen === 'attention' || screen.endsWith('/findings')) states.push(['a finding open', async () => { await page.click('tr.pick'); await page.waitForSelector('tr.evidence .timeline, tr.evidence .empty'); }], ['more shown', async () => { const b = await page.$('[data-act="page"]'); if (b) await b.click(); }]);
      if (screen.endsWith('/observed')) states.push(['a row open', async () => { await page.click('.orow.pick'); await page.waitForSelector('.odetail .facts'); await page.waitForSelector('.odetail pre'); }], ['more shown', async () => { await page.click('[data-act="page"]'); }]);
      // how a call is read (#212): a long list shown in full
      const more = async () => { const b = await page.$('.fwbody [data-fw="more"]'); if (b) await b.click(); };
      if (/^settings\/actions\/./.test(screen)) states.push(['a long list shown in full', more]);
      // a rule's Settings tab (#198): its patterns only
      if (/^rp-\d+\/settings$/.test(screen)) states.push(['its patterns only', async () => {
        const seen = await page.evaluate(() => ({ tabs: document.querySelectorAll('main [data-fw="tab"]').length, rows: document.querySelectorAll('.fwrule tbody tr').length, pagetabs: !document.querySelector('#tabs').hidden }));
        if (seen.tabs || !seen.rows || !seen.pagetabs) bad.push(`${width}px ${screen}: ${JSON.stringify(seen)}`);
      }]);
      if (screen.startsWith('settings/')) states.push(['no tabs of a rule', async () => { if (!(await page.evaluate(() => document.querySelector('#tabs').hidden))) bad.push(`${width}px ${screen}: the tabs of a rule show`); }]);
      // the Test page (#217): one call, then several lines with a prompt and a result, then a line that is wrong
      if (screen === 'settings/test') {
        const check = async () => { await page.click('[data-fw="check"]'); await page.waitForFunction(() => document.querySelector('[data-fw="check"]').textContent === 'Check'); };
        const seen = () => page.evaluate(() => ({ h1: document.querySelector('main h1').textContent, cards: document.querySelectorAll('.fwstep').length, match: [...document.querySelectorAll('.fwst.match')].map(e => e.closest('tr').querySelector('code').textContent).join(), badges: document.querySelectorAll('.fwtrules .badge').length, none: document.querySelectorAll('.fwnil').length, bad: document.querySelectorAll('main .bad').length }));
        const want = async (what, w) => { const s = await seen(); if (JSON.stringify(s) !== JSON.stringify({ h1: 'Test', ...w })) bad.push(`${width}px ${screen} (${what}): ${JSON.stringify(s)}`); };
        states.push(['the call of the page checked', async () => { await check(); await want('one', { cards: 3, match: 'secret_file_read', badges: 1, none: 3, bad: 0 }); }],
          ['a session of several lines', async () => { await page.fill('[data-fwin="calls"]', TRIAL.runs[1].text); await check(); await want('several', { cards: 3, match: 'steered_by_a_name,web_code_run', badges: 2, none: 2, bad: 0 }); }],
          ['a line that is wrong', async () => { await page.fill('[data-fwin="calls"]', 'WebFetch {"url": }\n' + 'x'.repeat(300)); await check(); await want('wrong', { cards: 3, match: 'steered_by_a_name,web_code_run', badges: 2, none: 2, bad: 1 }); }]);
      }
      if (screen === 'settings/actions') states.push(['Fetch open', async () => { await page.click('[data-fw="open"][data-id="action:fetch"]'); }], ['a long list in full', more],
        ['Not recognised listed in full', async () => { await page.click('[data-fw="open"][data-id="unknown"]'); await page.click('[data-fw="more"][data-id="unknown"]'); }],
        ['Call open, Known in full', async () => { await page.click('[data-fw="open"][data-id="action:call"]'); await page.click('[data-fw="more"][data-id="action:call|known"]'); }],
        // every part, list and value open: as many stored rows shown as there are
        ['everything open', async () => {
          const shown = await page.evaluate(() => {
            const main = document.querySelector('main'), next = () => [...main.querySelectorAll('.fwact[aria-expanded="false"], .fwbody [data-fw="more"]')].find(b => b.classList.contains('fwact') || /^(and|all) /.test(b.textContent));
            for (let b = next(), i = 0; b && i < 500; b = next(), i++) b.click();
            return [...main.querySelectorAll('[data-n]')].filter(e => !e.dataset.n || e.offsetParent !== null || !e.textContent).reduce((n, e) => n + Number(e.dataset.n), 0);
          });
          if (shown !== STORED) bad.push(`${width}px ${screen}: ${shown} definitions shown of ${STORED} stored`);
        }]);
      // the shipped patterns and the longer ones of the stand-in, each tab of all of them at once (#217); then every control of the form that opens something
      const press = sel => page.evaluate(sel => { for (const b of [...document.querySelectorAll('main ' + sel)]) b.click(); }, sel);
      if (screen === 'settings/patterns') {
        states.push(['every pattern open: Form', async () => { await press('.fwpat'); await page.waitForTimeout(600);
          const seen = await page.evaluate(() => ({ forms: document.querySelectorAll('.fwform').length, open: document.querySelectorAll('.fwitem.open').length, machines: document.querySelectorAll('.fwsm').length, define: document.querySelectorAll('[data-id^="define:"].fwpat').length, bar: !!document.querySelector('.savebar'),
            small: [...document.querySelectorAll('.fwedge')].filter(e => getComputedStyle(e.parentElement).flexDirection === 'row' && e.getBoundingClientRect().width < 60).length }));
          if (seen.forms !== seen.open || seen.machines !== seen.open - seen.define || seen.bar || seen.small) bad.push(`${width}px ${screen}: ${JSON.stringify(seen)}`); }],
          ['Text', () => press('[data-fw="edtab"][data-id$="|text"]')], ['SQL', () => press('[data-fw="edtab"][data-id$="|sql"]')],
          ['Form, a menu and a condition open', async () => { await press('[data-fw="edtab"][data-id$="|form"]'); await page.click('[data-fw="menu"][data-id="pattern:deep|s1.a1"]'); await page.click('[data-fw="cond"][data-id="pattern:deep|s1.a1.s2.a0"]'); }],
          // typing keeps the box, its caret and the words after it; a mistake shows the saved machine and is not saved
          ['a mistake typed, Full syntax, a new pattern and a new name', async () => {
            await page.click('[data-fw="edtab"][data-id="pattern:secret_seen|text"]'); const box = page.locator('textarea[data-id="pattern:secret_seen"]');
            await box.focus(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type('\n  THEN WITHIN 45m'); await page.waitForTimeout(900); await page.keyboard.type(' send'); await page.waitForTimeout(900);
            const seen = await page.evaluate(() => ({ text: document.activeElement.value, said: document.querySelector('.fwcode + .bad')?.textContent, old: !!document.querySelector('.fwfsm.old'), bar: document.querySelector('.savebar').textContent, dot: !!document.querySelector('.fwdot') }));
            if (!/THEN WITHIN 45m send$/.test(seen.text) || !/30/.test(seen.said) || !seen.old || !/secret_seen has an error and is not saved/.test(seen.bar) || !seen.dot) bad.push(`${width}px ${screen}: ${JSON.stringify(seen)}`);
            await page.click('[data-fw="syntax"]'); await page.click('[data-fw="newpattern"]'); await page.click('[data-fw="newname"]'); }],
          ['discarded', async () => { await page.click('[data-fw="discard"]'); if (await page.$('.savebar')) bad.push(`${width}px ${screen}: Discard leaves the bar`); }]);
      }
      if (screen === 'settings/actions') states.push(['a new action, a fact, a condition and a wrong value', async () => {
        await page.click('[data-fw="newaction"]'); await page.fill('[data-fwin="actname"]', 'A name of an action that is rather long for one line'); await page.keyboard.press('Tab');
        await page.fill('#fwnew [data-fwin="addval"]', 'a b'); await page.keyboard.press('Enter');
        if (!(await page.$eval('#fwnew', e => e.textContent)).includes('A program is one word')) bad.push(`${width}px ${screen}: a wrong value is not refused`);
        await page.click('#fwnew [data-fw="fact"]'); await page.click('.fwitem [data-fw="cond"]'); }],
        ['discarded', async () => { await page.click('[data-fw="discard"]'); }]);
      if (screen === 'settings/rules') states.push(['another rule', async () => { await page.click('[data-fw="tab"][data-id="rp-002"]'); }], ['a new rule', async () => { await page.click('[data-fw="newrule"]'); await page.fill('[data-fwin="newrulename"]', 'Leaks'); await page.keyboard.press('Enter'); }],
        // the box is left by the click on the button: the click must not be lost under the redraw
        ['its name changed and Discard clicked at once', async () => { await page.fill('[data-fwin="rulename"]', 'Leaks of data'); await page.click('[data-fw="discard"]'); await page.waitForTimeout(50); if (await page.$('.savebar')) bad.push(`${width}px ${screen}: the click on Discard was lost`); }]);
      for (const [state, act] of states) {
        await act(); await page.waitForTimeout(80);
        const m = await page.evaluate(measure), where = `${width}px ${screen} (${state}, main column ${m.main}px)`, fail = msg => bad.push(`${where}: ${msg}`);
        screens++;
        if (m.page[0] !== m.page[1]) fail(`the page is ${m.page[0]}px wide in a ${m.page[1]}px window`);
        if (m.wide.length) fail('wider than its box: ' + m.wide.join('; '));
        if (m.tall.length) fail('scrolls up and down inside the page: ' + m.tall.join('; '));
        if (m.observed.some(h => h > 44)) fail(`an Observed row is ${Math.max(...m.observed)}px tall`);
        if (screen.endsWith('/observed') && state === 'as loaded' && m.observed.length !== 25) fail(`${m.observed.length} rows shown, not 25`);
        if (m.findings.some(f => f.h >= 120)) fail(`a finding row is ${Math.round(Math.max(...m.findings.map(f => f.h)))}px tall`);
        if (m.findings.some(f => f.share < 0.55)) fail(`a finding's sentence has ${Math.round(100 * Math.min(...m.findings.map(f => f.share)))}% of its row`);
        if (m.findings.length > 50) fail(`${m.findings.length} findings in one screen: the lists show 25 at a time`);
      }
    }
    await page.close();
  }));
  // #153: the Lineage tab of every rule
  // [the steps of the path, the functions its views call (#155)]: the same for every rule since #198 (#217: 16 and 6)
  const COUNT = { 'rp-001': [16, 6], 'rp-002': [16, 6], 'rp-003': [16, 6], 'rp-004': [16, 6] };   // the three steps of #217
  await Promise.all(WIDTHS.map(async width => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    for (const [rule, [n, f]] of Object.entries(COUNT)) {
      for (const [form, url] of [['in a tab of its own', PAGE], ['in a console without the lineage route', FRAME + '?x=' + rule], ['in a console with the lineage route', FRAME + '?caps=lineage-embed&x=' + rule]]) {
        await page.goto('about:blank'); await page.goto(server.url + url + `#${rule}/lineage`);
        const ui = url === PAGE ? page.mainFrame() : await (await page.waitForSelector('#ui')).contentFrame(), graph = form.includes('with the');
        await ui.waitForSelector(graph ? '.lin-frame' : '.lin-list');
        const m = await ui.evaluate(measure), where = `${width}px ${rule}/lineage ${form}`, fail = msg => bad.push(`${where}: ${msg}`);
        screens++;
        if (m.page[0] !== m.page[1]) fail(`the page is ${m.page[0]}px wide in a ${m.page[1]}px window`);
        if (m.tall.length) fail('scrolls up and down inside the page: ' + m.tall.join('; '));
        const wide = m.wide.filter(w => !(graph && /^(div\.lin-wrap|iframe\.lin-frame) /.test(w)));
        if (wide.length) fail('wider than its box: ' + wide.join('; '));
        const seen = await ui.evaluate(() => ({ rows: document.querySelectorAll('.lin-list li').length, frames: document.querySelectorAll('iframe').length, foot: document.querySelector('.lin-foot').textContent, link: !!document.querySelector('.lin a[href*="/console/datalineage"]'), h: (document.querySelector('.lin-frame') || {}).clientHeight }));
        if (!seen.foot.startsWith(n + ' resources')) fail(`the path has "${seen.foot.slice(0, 20)}", not ${n} resources`);
        if (graph) {
          const inner = await (await ui.waitForSelector('.lin-frame')).contentFrame(); await inner.waitForSelector('#n');
          const asked = await inner.evaluate(() => document.querySelector('#n').textContent);
          if (asked !== (n + f) + ' resources') fail(`the frame was asked for ${asked}`);
          if (seen.rows || seen.frames !== 1 || seen.h < 440) fail('the frame is not the only form shown, or is too low: ' + JSON.stringify(seen));
        } else if (seen.rows !== n + f || seen.frames || seen.link !== (url === PAGE)) fail('the list: ' + JSON.stringify(seen));
      }
    }
    await page.close();
  }));
  // #150: on the start page the first finding shows without scrolling in the frame the console gives the page on a laptop,
  // and the header has a pill only when the page is not updating
  const page = await browser.newPage({ viewport: { width: 968, height: 600 } });
  await page.goto(server.url + PAGE + '#attention'); await page.waitForSelector('tr.pick');
  const first = await page.evaluate(() => ({ bottom: Math.round(document.querySelector('tr.pick').getBoundingClientRect().bottom), tiles: document.querySelectorAll('.tile').length, pill: document.querySelector('#conn').className }));
  screens++;
  if (first.bottom > 600) bad.push(`968 × 600 attention: the first finding ends at ${first.bottom}px, below the window`);
  if (first.tiles) bad.push('968 × 600 attention: the start page has tiles');
  if (first.pill.includes('pill')) bad.push(`968 × 600 attention: the header shows a pill while the page is updating (${first.pill})`);
  await page.close();
} finally { await browser.close(); await server.close(); }
assert.deepEqual(bad, [], 'layout');
console.log(`ok: ${screens} screens at ${WIDTHS.join(', ')}px (the settings also at ${NARROW}px, every stored definition shown when all is open): nothing in the main column scrolls sideways or inside the page, Observed rows are one line, a finding's sentence keeps its row, a rule's Settings tab with its patterns only, how a call is read on Call and Run, the pages of the rule framework with every tab, form and Save bar, and with no tabs of a rule, the first finding of the start page shows at 968 × 600, the Lineage tab shows the path of each rule as a frame or as a list`);
