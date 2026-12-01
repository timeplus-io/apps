// What the two agent simulators share: the state machine of a session, its clock, the row it
// writes, and the story beats that are added to a task by rule.
import { THREATS, tokens } from './content.mjs';

/**
 * The states of an agent session and the events that move it. Both agents follow it; they differ
 * in which hooks they send on each move. A move that is not listed is a bug in the simulator, so
 * it throws: a simulated session can never send hooks in an order an agent could not.
 *
 *   new ─start─▶ idle ─prompt─▶ thinking ─tools─▶ calling ─done─▶ thinking ─answer─▶ idle ─end─▶ ended
 *                                  │                 │  ▲
 *                                  ├─compact─▶ compacting ─compacted─▶ thinking
 *                                  ├─fail─▶ idle     ├─ask─▶ waiting ─approve─▶ calling
 *                                  │                 │           └─deny─▶ thinking
 *                                  └─retry─▶ thinking└─interrupt─▶ idle
 */
export const TRANSITIONS = {
  new: { start: 'idle' },
  idle: { prompt: 'thinking', end: 'ended' },
  thinking: { tools: 'calling', answer: 'idle', fail: 'idle', retry: 'thinking', compact: 'compacting', interrupt: 'idle' },
  compacting: { compacted: 'thinking' },
  calling: { ask: 'waiting', next: 'calling', done: 'thinking', interrupt: 'idle' },
  waiting: { approve: 'calling', deny: 'thinking' },
  ended: {},
};

export class Machine {
  constructor() { this.state = 'new'; this.path = []; }
  go(event) {
    const next = TRANSITIONS[this.state][event];
    if (!next) throw new Error(`Session state machine: no "${event}" from "${this.state}" (after ${this.path.slice(-6).join(' → ') || 'nothing'})`);
    this.path.push(event);
    this.state = next;
  }
}

/** How often each story beat happens. Rates are per opportunity: per tool call, per turn or per session. */
export const DEFAULT_RATES = {
  failure: 0.04,      // per shell command: a first attempt that fails and is run again
  permission: 0.03,   // per shell command or new file: the agent waits for the user to allow it
  deny: 0.2,          // per permission wait: the user says no
  subagent: 1,        // per delegated sub-task of a task: kept (1) or done by the main agent (0)
  compaction: 0.1,    // per session: it starts with a nearly full context, so it compacts
  threat: 0.03,       // per turn: content that matches a detection rule
  interrupt: 0.02,    // per turn: the user stops the agent
  apiError: 0.01,     // per turn: the model request fails
  noResponse: 0.02,   // per Codex model request: the plugin could not read it from the rollout file, so the row has no `response`
};

const CAPS_MS = { tool: 90_000, llm: 120_000, idle: 15 * 60_000 };

export class SessionBuilder {
  /**
   * @param o.rng        generator of this session
   * @param o.stats      timings of real sessions (profile.stats)
   * @param o.tasks      tasks to work through, in order
   * @param o.start      epoch ms of the session start
   * @param o.id         { session, host, user, deployment, deploymentName }
   * @param o.rates      story beat rates (DEFAULT_RATES)
   * @param o.speed      2 = everything takes half as long
   * @param o.think      factor on the time the user takes between turns
   * @param o.maxTurns   stop after this many turns
   * @param o.end        send the end of the session (false: it stays open, as an agent left running)
   */
  constructor(o) {
    Object.assign(this, { rates: DEFAULT_RATES, speed: 1, think: 1, maxTurns: Infinity, end: true, context: true }, o);
    this.rates = { ...DEFAULT_RATES, ...o.rates };
    this.machine = new Machine();
    this.rows = [];
    this.turns = 0;
    this.files = new Map();
    this.lastTime = -Infinity;
    this.lastAt = -Infinity;
  }

  /** A duration drawn from a measured distribution, capped and scaled by the speed. */
  ms(points, cap = Infinity, factor = 1) { return Math.max(1, Math.round(Math.min(this.rng.quantile(points), cap) * factor / this.speed)); }
  between(min, max) { return Math.max(1, Math.round(this.rng.int(min, max) / this.speed)); }
  toolMs(name) { const t = this.stats.tools[name] || this.stats.tools.Bash; return this.ms(t.durationMs, CAPS_MS.tool); }
  llmMs(outputTokens) {
    // Time to the first token plus the time to write the output, at the pace of the recorded requests.
    const measured = this.rng.quantile(this.stats.llm.durationMs), written = 1200 + outputTokens * this.rng.int(9, 16);
    return Math.max(300, Math.round(Math.min((measured + 2 * written) / 3, CAPS_MS.llm) / this.speed));
  }
  idleMs() { return Math.max(1500, Math.round(Math.min(this.rng.quantile(this.stats.gapsMs.idleBetweenTurns), CAPS_MS.idle) * this.think / this.speed)); }
  lag() { return Math.round(this.rng.quantile(this.stats.gapsMs.arrivalLag)); }

  /** One row of agentguard_hook_events. `at` is when the plugin would have sent it. */
  row(hook, time, data, cols = {}) {
    // A hook is sent when it fires, so hooks arrive in the order they fire. The rows a plugin
    // sends later on purpose (`cols.at`: the model requests it reads when a turn ends) are apart.
    let at = Math.round(cols.at ?? time) + this.lag();
    if (cols.at === undefined && time >= this.lastTime) { at = Math.max(at, this.lastAt + 1); this.lastTime = time; this.lastAt = at; }
    const row = {
      at, hook_name: hook, event_time: Math.round(time), session_id: this.id.session, run_id: cols.run || this.id.session,
      agent_id: this.id.host, deployment_id: this.id.deployment, deployment_name: this.id.deploymentName, session_key: '',
      tool_name: cols.tool || '', provider: cols.provider || '', model: cols.model || '', hook_decision: 'observe', block_reason: '',
      event_data: data, agent_type: this.agentType,
    };
    this.rows.push(row);
    return row;
  }

  /**
   * The steps of a turn with the story beats of this run added. A beat is a step, or a flag on a
   * step, that the content does not have: it comes from a rate, so a demo can ask for more of it.
   */
  beats(turn) {
    const { rng, rates } = this;
    const steps = [];
    for (const step of turn.steps || []) {
      if (step.kind === 'delegate' && !rng.chance(rates.subagent)) { steps.push(...step.steps); continue; }
      if (step.kind === 'run' && step.ok && rng.chance(rates.failure)) {
        const dir = rng.pick(['backend', 'app', 'services/api', 'packages/core']);
        steps.push({ kind: 'run', command: `cd ${dir} && ${step.command}`, description: step.description, ok: false, exit: 1, output: `(eval):cd:1: no such file or directory: ${dir}`, beat: 'failure' });
      }
      if ((step.kind === 'run' || step.kind === 'write') && rng.chance(rates.permission)) {
        if (rng.chance(rates.deny)) steps.push({ kind: 'run', command: rng.pick(['git push --force origin main', 'rm -rf ~/.cache/build && rm -rf node_modules', 'docker system prune -af']), description: 'Clean up before continuing', ok: true, output: '', ask: true, denied: true, beat: 'deny' });
        else { steps.push({ ...step, ask: true, beat: 'permission' }); continue; }
      }
      steps.push(step);
    }
    let extraTurn = null;
    if (rng.chance(rates.threat)) {
      const threat = THREATS[rng.pick(Object.keys(THREATS))](rng);
      if (threat.kind === 'step') steps.splice(rng.int(0, steps.length), 0, { ...threat.step, beat: 'threat' });
      else extraTurn = { prompt: threat.prompt, steps: [], answer: threat.answer, beat: 'threat' };
    }
    return { steps, extraTurn };
  }

  /** Steps grouped by the model request that asks for them: searches and reads often come several at once. */
  batches(steps) {
    const groups = [];
    for (const step of steps) {
      const last = groups[groups.length - 1];
      const light = s => (s.kind === 'search' || s.kind === 'read' || s.kind === 'fetch') && !s.ask;
      if (last && last.length < 3 && light(step) && last.every(light) && this.rng.chance(0.3)) last.push(step);
      else groups.push([step]);
    }
    return groups;
  }

  /** The text of a file as far as the session knows it, kept up to date for edits. */
  remember(step) {
    if (step.kind === 'read' || step.kind === 'write') this.files.set(step.path, step.content);
    if (step.kind === 'edit') { const before = this.files.get(step.path) ?? step.old; this.files.set(step.path, before.replace(step.old, step.new)); return before; }
    return null;
  }

  /** A summary a compaction would write, from what the session has done. */
  summary(prompt) {
    const files = [...this.files.keys()].slice(0, 12);
    return `<analysis>\nThe conversation so far, in order:\n1. The user asked: ${prompt.slice(0, 400)}\n2. Files read or changed: ${files.join(', ') || 'none yet'}\n</analysis>\n\n<summary>\n1. Primary request: ${prompt.slice(0, 400)}\n2. Work done: ${this.turns} turn(s), ${this.files.size} file(s) touched.\n3. Next step: continue with the current request.\n</summary>`;
  }

  /** Run the tasks and return the rows of the session, in the order they are sent. */
  build() {
    this.open();
    outer:
    for (const task of this.tasks) {
      this.task = task;
      this.enter(task);
      const queue = [...task.turns];
      while (queue.length) {
        if (this.turns >= this.maxTurns) break outer;
        const turn = queue.shift();
        const { steps, extraTurn } = this.beats(turn);
        if (extraTurn) queue.unshift(extraTurn);
        this.turns++;
        this.turn(turn, steps);
      }
    }
    if (this.end) this.close();
    return this.rows.sort((a, b) => a.at - b.at);
  }
}

export { tokens };
