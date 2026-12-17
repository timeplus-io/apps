// Live check of the Lineage tab (#153, functions: #155): reads the topology of an installed app the way the page
// does and works out the resources of every threat and the functions its views call.
//   TIMEPLUS_APP_URL (default http://localhost:8000), TIMEPLUS_WORKSPACE (default), TIMEPLUS_USER, TIMEPLUS_PASSWORD, AGENTGUARD_DB (ag)
// Reads only. Fails when a threat has no path from the events of the agents to the findings, or when no function
// is joined to it (every threat reads the tool events, which a function fills).
import { FROM, TO, ruleLineage } from '../../web/threat-monitor/src/lineage.js';
import { RULES } from '../../rules/rules.mjs';
const THREATS = RULES.map(r => r.id);   // the rules the framework ships (#198)

const env = process.env, url = (env.TIMEPLUS_APP_URL || env.AGENTGUARD_TIMEPLUS_URL || 'http://localhost:8000').replace(/\/$/, ''), ws = env.TIMEPLUS_WORKSPACE || 'default', db = env.AGENTGUARD_DB || env.AGENTGUARD_DATABASE || 'ag';
const user = env.TIMEPLUS_USER || env.AGENTGUARD_USERNAME, pass = env.TIMEPLUS_PASSWORD || env.AGENTGUARD_PASSWORD;
const res = await fetch(`${url}/${ws}/api/v1beta2/topology?db=${db}&extraResources=udf`, { headers: user ? { Authorization: 'Basic ' + Buffer.from(user + ':' + pass).toString('base64') } : {} });
if (!res.ok) { console.error(`topology: ${res.status} ${(await res.text()).slice(0, 300)}`); process.exit(1); }
const topology = await res.json();
let bad = 0;
for (const rule of THREATS) {
  const g = ruleLineage(topology, db, rule), names = g.nodes.map(n => n.name);
  const ok = names.length >= 3 && names[0] === FROM && names.at(-1) === TO && g.nodes.every(n => n.name === FROM || n.reads.length) && g.functions.length > 0;
  if (!ok) bad++;
  console.log(`${ok ? 'ok ' : 'BAD'} ${rule}: ${names.length} resources, rule views ${g.finals.join(', ') || 'not found'}, ${g.functions.length} functions: ${g.functions.map(f => f.name).join(', ') || 'none'}`);
}
console.log(`${topology.nodes.length} nodes (${topology.nodes.filter(n => n.type === 'udf').length} functions) and ${topology.edges.length} edges in ${db} at ${url}`);
process.exit(bad ? 1 : 0);
