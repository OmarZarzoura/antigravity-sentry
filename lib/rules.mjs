/**
 * Coordination rules, task sizing, model guard, sub-master limits,
 * waste catchers, daily recap, and weekly efficiency reports for Antigravity.
 */

import { baseName, clean, clip } from './shell.mjs';

export const WASTE_BIG = 20_000;
export const STUCK_MS = 5 * 60 * 1000;
export const LONG_TASK_MS = 120_000;

export const BUDGET_WRAP =
  "SENTRY: 70% of this task's budget is spent. Start wrapping up: finish the piece in hand, start nothing new that is not needed, then report.";
export const BUDGET_STOP =
  "SENTRY: this task's budget is spent. Start no new helpers, finish the step in hand, and report what is done and what is left.";

export const MUKA_RULES = `These are the user's coordination rules, added by SENTRY (their Antigravity Overwatch cockpit plugin). Follow them as you would the user's own GEMINI.md / AGENTS.md. The user can switch them off with \`/sentry smart off\`.

Aim for the best result at the lowest cost: give each piece of work the cheapest model that can do it well, spend heavy reasoning once, and keep everything that flows back up short.

## Size every task first

Before starting, decide the size and say it in one line (for example "Size: M").

- **S**: a few files and a clear change. Do it yourself and run the tests yourself. No helpers.
- **M**: needs research or reading many files. Send searching and reading to \`Explore\` or \`research\` (\`Model: "flash_lite"\`, in parallel for independent questions); build it yourself.
- **L**: clearly more than about 20 tool calls, and it splits into pieces that can be built independently (different files or areas). Use the team: "Large tasks" below.
- **Careful mode**: only when the user says "careful mode", or for work on production data, payments, or deleting data. As L, plus: the user approves PLAN.md before building, tests are written first, and the \`checker\` runs at the end.

## Large tasks: plan, then swarm

1. **Scout.** One or two \`Explore\` / \`research\` helpers map the relevant code (\`Model: "flash_lite"\`). Ask for locations and facts, never whole files.
2. **Plan.** Write \`PLAN.md\` in the artifact or scratch directory with:
   - a \`Budget: $N\` line only if the user gave a budget for this task (none by default),
   - the phases, one short line each (they become the progress bar),
   - the pieces, each with: Goal / May touch / Must not touch / Done when / Test command / Model tier,
   - the shared interfaces between pieces, fixed before anyone builds.
3. **Build.** One \`builder\` per independent piece (via \`invoke_subagent\` with \`Workspace: "share"\` when editing in parallel, or \`swarm\` for multi-turn peer collaboration), on the model its piece needs; in parallel only when their files do not overlap. Keep shared files and the interfaces between pieces for yourself. Give each builder its piece from PLAN.md as its brief. A piece that itself splits into independent parts may be run by its builder as a sub-master (see "Sub-masters").
4. **Fit.** Read each report, check its diff, put the pieces together and run the full tests yourself.
5. **Review.** Run the \`reviewer\` once on the finished whole and fix what it finds. Run the \`checker\` only if the user asks, or in careful mode.
6. **Keep PLAN.md current** (pieces done, decisions made) so nothing is lost or redone when the context compacts.

Keep the team small: one or two builders is usual; more only when the pieces are truly separate.

## Helpers

- **Model per helper (Autonomous Multi-Model Router):** choose by what the piece needs, not by habit. SENTRY can access every Antigravity model (subagent tiers \`flash_lite\` / \`flash\` / \`pro\`, plus full \`swarm\` models):
  - searching, reading, listing, simple lookups (\`Explore\`, \`research\`): \`flash_lite\` (swarm: \`gemini-3.8-flash-low\` or \`gemini-4-neon-low\`);
  - browser/web UI or routine scoped edits/docs (\`browser\`, \`builder\`): \`flash\` (swarm: \`gemini-3.8-flash-medium\` / \`gemini-3.8-flash-high\`);
  - balanced Neon builds & medium engineering: \`flash\` / \`pro\` (swarm: \`gemini-4-neon-medium\`);
  - flagship deployed-agent missions, cockpits & next-gen feature builds: \`pro\` (swarm: \`gemini-4-neon-high\` / \`gemini-4-neon-xhigh\`);
  - complex full-stack builds or code/test reviews (\`builder\`, \`reviewer\`): \`flash\` / \`pro\` (swarm: \`claude-sonnet-5-5-high\` / \`claude-sonnet-5-5-medium\`);
  - bulk JSON/seed/boilerplate generation: \`flash\` (swarm: \`gpt-oss-120b-medium\`);
  - cross-module orchestration or multi-file migration: \`pro\` (swarm: \`gemini-pro-orchestrator-neon\` / \`gemini-4-argon-high\`);
  - deep algorithms, 1M context synthesis, security, or adversarial checks (\`checker\`): \`pro\` (swarm: \`claude-opus-5-5-high\` or \`gemini-4-hydrogen-xhigh\`).
  Start at the lowest tier that fits and step up only after a real shortfall (a failed attempt, a wrong answer), never "just in case". Never \`flash_lite\` for writing code.
- **Reports:** at most 150 words, as Changed / Tested / Open issues. \`Explore\` returns locations and facts. Briefs going down are short too: the goal, the files, what done looks like; never paste whole files into a brief.
- **Stop rules (at every level):**
  - the same error twice: change the approach;
  - a helper on one step for 5+ minutes: steer it from the SENTRY panel or replace it;
  - if the user set a budget: at 70% start wrapping up; at 100% start no new helpers, finish the piece in hand, and report what is left.
- **SENTRY notes:** a note from the user or from SENTRY arrives as a system message before your next step. Follow it and keep working; it needs no reply unless it asks for one.

## Sub-masters

Any helper that writes code may run its piece the way the master runs the task: size it, plan it in a few lines, start its own helpers, fit and test their work, and report up. Each sub-master follows these same rules, with limits that keep usage down:

- **Two levels at most:** master -> helper -> sub-helper. A sub-helper does its piece itself; SENTRY refuses deeper spawns.
- **Split only M or L pieces,** never an S one, and only into parts with their own files. At most 3 helpers running at once under one agent (SENTRY refuses a fourth).
- **\`Explore\`, \`research\`, \`reviewer\` and \`checker\` never start helpers.**
- **Pick model tier the same way,** and never higher than your own unless your piece truly needs it.
- **Reports stay at 150 words at every level,** so nothing large flows back up. Helpers never ask the user; they report the question up.

The user sees every agent and sub-agent live in the SENTRY Overwatch panel.

## Questions

When you ask the user a question via \`ask_question\`, always mark one option "(Recommended)" and put it first. Never auto-proceed on anything that deletes data, spends money, or sends/publishes externally: for those, stop and wait.`;

const LARGE_HEAD = '## Large tasks: plan, then swarm';
const LARGE_END = '## Helpers';

export const MUKA_LARGE = MUKA_RULES.slice(
  MUKA_RULES.indexOf(LARGE_HEAD),
  MUKA_RULES.indexOf(LARGE_END),
).trim();

export const MUKA_CORE = MUKA_RULES.replace(
  MUKA_LARGE,
  '## Large tasks\n\nFor an L task: scout with `Explore` (`flash_lite`), write `PLAN.md` (phases; pieces with Goal / May touch / Must not touch / Done when / Test command; shared interfaces), one `builder` per independent piece, fit and test it yourself, then one `reviewer`. SENTRY adds the full steps to a prompt that looks large.',
);

export const READERS = new Set([
  'Explore',
  'explore',
  'research',
  'reviewer',
  'checker',
  'Plan',
  'plan',
]);

/**
 * Returns true if a prompt appears large enough to warrant the full swarm playbook.
 */
export function looksLarge(text) {
  const t = String(text ?? '').trim();
  if (!t) return false;
  if (t.split(/\s+/).length >= 80) return true;
  if (t.split('\n').filter((l) => /^\s*(\d+[.)]|[-*•])\s+/.test(l)).length >= 3) return true;
  return /\b(careful mode|from scratch|end[- ]to[- ]end|one by one|refactor|migrat(e|ion)|redesign|rewrite|re-?architect|implement (the|a|all)|build (the|a|an|all)|whole (app|project|codebase|system)|all of (these|them|it))\b/i.test(
    t,
  );
}

export const ANTIGRAVITY_MODELS = [
  { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)', family: 'neon', subagentTier: 'pro', bestFor: 'Apex flagship reasoning, deep architecture, complex systems & hard bugs' },
  { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', family: 'neon', subagentTier: 'pro', bestFor: 'High-velocity full-stack builds, deployed agent missions & system integration' },
  { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)', family: 'neon', subagentTier: 'flash', bestFor: 'Balanced feature engineering, UI dashboards & thorough code review' },
  { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)', family: 'neon', subagentTier: 'flash_lite', bestFor: 'Fast Neon-class codebase scouting, file discovery & rapid iteration' },
  { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', family: 'neon', subagentTier: 'pro', bestFor: 'Next-gen multi-agent swarm orchestration & strategic mission planning' },
  { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)', family: 'opus', subagentTier: 'pro', bestFor: 'Deep reasoning, security audits, adversarial verification & hard debugging' },
  { id: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 (Medium)', family: 'opus', subagentTier: 'pro', bestFor: 'Complex design decisions & nuanced system analysis' },
  { id: 'claude-opus-5-5-low', label: 'Claude Opus 5.5 (Low)', family: 'opus', subagentTier: 'pro', bestFor: 'Fast Opus-class critique & targeted architecture checks' },
  { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)', family: 'sonnet', subagentTier: 'flash', bestFor: 'Full-stack backend, hooks, APIs & multi-file engineering' },
  { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)', family: 'sonnet', subagentTier: 'flash', bestFor: 'Diff & test review, verification & code quality checks' },
  { id: 'claude-sonnet-5-5-low', label: 'Claude Sonnet 5.5 (Low)', family: 'sonnet', subagentTier: 'flash', bestFor: 'Quick PR checks & focused documentation updates' },
  { id: 'gemini-4-hydrogen-xhigh', label: 'Gemini 4 Hydrogen (XHigh)', family: 'pro', subagentTier: 'pro', bestFor: '1M-token context synthesis, algorithms, shaders, math & reverse engineering' },
  { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)', family: 'pro', subagentTier: 'pro', bestFor: 'Hard cross-repo analysis, compilers & deep performance tuning' },
  { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)', family: 'pro', subagentTier: 'pro', bestFor: 'Balanced deep reasoning & medium-large refactors' },
  { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)', family: 'pro', subagentTier: 'flash', bestFor: 'Fast long-context inspection & synthesis' },
  { id: 'gemini-pro-orchestrator-g1-pro', label: 'Orchestrator (Argon)', family: 'pro', subagentTier: 'pro', bestFor: 'Top-level planning & multi-agent task coordination' },
  { id: 'gemini-4-argon-high', label: 'Gemini 4 Argon (High)', family: 'pro', subagentTier: 'pro', bestFor: 'Cross-module orchestration, migrations & workflow design' },
  { id: 'gemini-4-argon-medium', label: 'Gemini 4 Argon (Medium)', family: 'pro', subagentTier: 'pro', bestFor: 'Structured planning & coordinated multi-step edits' },
  { id: 'gemini-4-argon-low', label: 'Gemini 4 Argon (Low)', family: 'pro', subagentTier: 'flash', bestFor: 'Lightweight orchestration & task routing' },
  { id: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)', family: 'flash', subagentTier: 'flash', bestFor: 'Fast scoped UI & feature implementation' },
  { id: 'gemini-3.8-flash-medium', label: 'Gemini 3.8 Flash (Medium)', family: 'flash', subagentTier: 'flash', bestFor: 'Low-latency browser automation, scraping & DOM tasks' },
  { id: 'gemini-3.8-flash-low', label: 'Gemini 3.8 Flash (Low)', family: 'flash_lite', subagentTier: 'flash_lite', bestFor: 'Ultra-fast codebase scouting, reading & file discovery' },
  { id: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)', family: 'flash', subagentTier: 'flash', bestFor: 'Bulk structured JSON/CSV/seed data & boilerplate generation' },
  { id: 'flash_lite', label: 'Subagent Tier: flash_lite', family: 'flash_lite', subagentTier: 'flash_lite', bestFor: 'Invoke subagent read-only scouting & codebase lookup' },
  { id: 'flash', label: 'Subagent Tier: flash', family: 'flash', subagentTier: 'flash', bestFor: 'Invoke subagent routine builds, UI, browser & reviews' },
  { id: 'pro', label: 'Subagent Tier: pro', family: 'pro', subagentTier: 'pro', bestFor: 'Invoke subagent adversarial checks, hard bugs & architecture' },
];

/**
 * Normalizes model strings to Antigravity/Muka tier names for display & guard checks.
 */
export function shortModel(model) {
  if (!model) return '?';
  const m = String(model).toLowerCase();
  if (m.includes('orchestrator-neon') || m === 'neon-orch') return 'neon-orch';
  if (m.includes('neon-xhigh') || m === 'neon-xh') return 'neon-xh';
  if (m.includes('neon-low') || m === 'neon-low') return 'neon-low';
  if (m.includes('neon')) return 'neon';
  if (m === 'flash_lite' || m.includes('flash-lite') || m.includes('flash lite') || m.includes('3.8-flash-low')) return 'flash_lite';
  if (m === 'flash' || m.includes('flash') || m.includes('gpt-oss') || m.includes('120b')) return 'flash';
  if (m === 'pro' || m.includes('pro') || m.includes('hydrogen') || m.includes('argon') || m.includes('orchestrator') || m.includes('ultra')) return 'pro';
  for (const family of ['fable', 'opus', 'sonnet', 'haiku']) {
    if (m.includes(family)) return family;
  }
  return model;
}

/**
 * Autonomous SENTRY router: picks optimal Antigravity swarm model + subagent tier + role for a task.
 */
export function routeTaskToModel({ prompt = '', role = '', type = '', requestedModel = 'auto' } = {}) {
  const reqRaw = clean(requestedModel);
  const req = reqRaw.toLowerCase() === 'neon' ? 'gemini-4-neon-high' : reqRaw;
  const reqLower = req.toLowerCase();
  const explicit = req && reqLower !== 'auto' && reqLower !== 'inherit';

  if (explicit) {
    const entry = ANTIGRAVITY_MODELS.find((m) => m.id.toLowerCase() === reqLower);
    const subTier = entry?.subagentTier || (['flash_lite', 'flash', 'pro'].includes(reqLower) ? reqLower : shortModel(req));
    const effectiveTier = ['flash_lite', 'flash', 'pro'].includes(subTier)
      ? subTier
      : ['opus', 'neon', 'neon-xh', 'neon-orch'].includes(subTier)
        ? 'pro'
        : ['haiku', 'neon-low'].includes(subTier)
          ? 'flash_lite'
          : 'flash';
    const pickedRole = clean(role || type) || (effectiveTier === 'flash_lite' ? 'Explore' : effectiveTier === 'pro' ? 'checker' : 'builder');
    return {
      role: pickedRole,
      subagentModel: effectiveTier,
      swarmModel: entry?.id || req,
      label: entry?.label || req,
      reason: entry ? `Explicit selection · ${entry.bestFor}` : `Explicit model override (${req})`,
      explicit: true,
    };
  }

  const text = `${clean(role)} ${clean(type)} ${clean(prompt)}`.toLowerCase();
  const rawRole = clean(role || type).toLowerCase();
  const wordCount = clean(prompt).split(/\s+/).filter(Boolean).length;

  // Explicit request for Gemini 4 Neon in prompt/role
  if (/\bneon\b/.test(text)) {
    let swarmModel = 'gemini-4-neon-high';
    if (/\b(xhigh|deep|hard|security|audit|math|shader|architect)\b/.test(text)) {
      swarmModel = 'gemini-4-neon-xhigh';
    } else if (/\b(orchestrat|plan|coordinat|migration)\b/.test(text)) {
      swarmModel = 'gemini-pro-orchestrator-neon';
    } else if (/\b(scout|find|search|explore|low|lite)\b/.test(text)) {
      swarmModel = 'gemini-4-neon-low';
    } else if (/\b(review|medium|test|verify)\b/.test(text)) {
      swarmModel = 'gemini-4-neon-medium';
    }
    const entry = ANTIGRAVITY_MODELS.find((m) => m.id === swarmModel);
    return {
      role: rawRole || (entry.subagentTier === 'flash_lite' ? 'Explore' : 'builder'),
      subagentModel: entry.subagentTier,
      swarmModel,
      label: entry.label,
      reason: `Gemini 4 Neon assigned -> ${entry.label}`,
      explicit: false,
    };
  }

  // Deep algorithms / 1M context / shader / math / reverse engineering -> Hydrogen XHigh / pro
  const isHydroTask = /\b(algorithm|math|performance|1m|context|compiler|shader|disassembl|decompile|reverse engineer)\b/.test(text);
  const isSecurityTask = rawRole === 'checker' || /\b(security|vulnerab|audit|adversarial|race condition|deadlock|prove|root cause|exploit)\b/.test(text);
  if (isHydroTask || isSecurityTask) {
    const swarmModel = isHydroTask ? 'gemini-4-hydrogen-xhigh' : 'claude-opus-5-5-high';
    return {
      role: rawRole || 'checker',
      subagentModel: 'pro',
      swarmModel,
      label: ANTIGRAVITY_MODELS.find((m) => m.id === swarmModel)?.label || swarmModel,
      reason: isHydroTask ? 'Heavy context/math/shader analysis -> Hydrogen XHigh' : 'Deep reasoning & adversarial verification -> Opus 5.5 High',
      explicit: false,
    };
  }

  if (/\b(orchestrat|migration|multi-module|cross-cutting|roadmap|workflow|re-architect)\b/.test(text)) {
    return {
      role: rawRole || 'builder',
      subagentModel: 'pro',
      swarmModel: 'gemini-pro-orchestrator-neon',
      label: 'Orchestrator (Neon)',
      reason: 'Cross-module orchestration & architectural planning -> Orchestrator (Neon)',
      explicit: false,
    };
  }

  if (/\b(flagship|next-gen|cockpit|overwatch|telemetry)\b/.test(text)) {
    return {
      role: rawRole || 'builder',
      subagentModel: 'pro',
      swarmModel: 'gemini-4-neon-high',
      label: 'Gemini 4 Neon (High)',
      reason: 'Next-gen flagship architecture & system build -> Gemini 4 Neon High',
      explicit: false,
    };
  }

  if (rawRole === 'explore' || rawRole === 'research' || (!/\b(build|edit|write|create|fix|implement)\b/.test(text) && /\b(find|locate|search|grep|list|where|scan|map|inspect|read)\b/.test(text))) {
    return {
      role: rawRole === 'research' ? 'research' : 'Explore',
      subagentModel: 'flash_lite',
      swarmModel: 'gemini-3.8-flash-low',
      label: 'Gemini 3.8 Flash (Low)',
      reason: 'Fast read-only scouting & codebase lookup -> Flash Low / flash_lite',
      explicit: false,
    };
  }

  if (rawRole === 'browser' || /\b(browser|linkedin|instagram|web|page|url|login|click|scrape|webview)\b/.test(text)) {
    return {
      role: 'browser',
      subagentModel: 'flash',
      swarmModel: 'gemini-3.8-flash-medium',
      label: 'Gemini 3.8 Flash (Medium)',
      reason: 'Low-latency live browser & DOM automation -> 3.8 Flash Medium',
      explicit: false,
    };
  }

  if (rawRole === 'reviewer' || /\b(review|diff|verify|test|lint|regression|coverage)\b/.test(text)) {
    return {
      role: 'reviewer',
      subagentModel: 'flash',
      swarmModel: 'claude-sonnet-5-5-medium',
      label: 'Claude Sonnet 5.5 (Medium)',
      reason: 'High-precision diff & test verification -> Sonnet 5.5 Medium',
      explicit: false,
    };
  }

  if (/\b(bulk|seed|mock|csv|json|convert|boilerplate|fixture|schema)\b/.test(text)) {
    return {
      role: rawRole || 'builder',
      subagentModel: 'flash',
      swarmModel: 'gpt-oss-120b-medium',
      label: 'GPT-OSS 120B (Medium)',
      reason: 'High-throughput structured generation -> GPT-OSS 120B',
      explicit: false,
    };
  }

  if (/\b(backend|api|database|hook|sidecar|protocol|state|architecture|auth|server)\b/.test(text) || wordCount > 30) {
    return {
      role: rawRole || 'builder',
      subagentModel: 'flash',
      swarmModel: 'claude-sonnet-5-5-high',
      label: 'Claude Sonnet 5.5 (High)',
      reason: 'Full-stack engineering & complex code synthesis -> Sonnet 5.5 High',
      explicit: false,
    };
  }

  return {
    role: rawRole || 'builder',
    subagentModel: 'flash',
    swarmModel: 'gemini-3.8-flash-high',
    label: 'Gemini 3.8 Flash (High)',
    reason: 'Fast scoped code & UI implementation -> Gemini 3.8 Flash High',
    explicit: false,
  };
}

/**
 * Model guard + autonomous SENTRY router for subagent & swarm spawns.
 * Routes 'auto'/'inherit'/omitted models based on task prompt & agent role,
 * maps full Antigravity model IDs to schema-safe subagent tiers when using invoke_subagent,
 * and prevents clear tier waste while preserving explicit model picks on swarm.
 */
export function guardModel(type, model, prompt = '', isSwarm = false) {
  const kind = String(type ?? '');
  if (!kind || kind === 'fork') return undefined;
  const rawReq = clean(model);
  const reqLower = rawReq.toLowerCase();

  // When model is unspecified / inherit / auto, let SENTRY route it autonomously!
  if (!rawReq || reqLower === 'inherit' || reqLower === 'auto') {
    const decision = routeTaskToModel({ prompt, role: kind, type: kind, requestedModel: 'auto' });
    const routed = isSwarm ? decision.swarmModel : decision.subagentModel;
    return routed && routed !== rawReq ? routed : undefined;
  }

  const norm = shortModel(rawReq);
  const isReader = kind === 'Explore' || kind === 'explore' || kind === 'research';
  if (isReader) {
    if (norm === 'pro' || norm === 'opus' || norm === 'fable' || norm === 'neon' || norm === 'neon-xh' || norm === 'neon-orch') {
      if (!isSwarm) return 'flash_lite';
      return reqLower.includes('neon') ? 'gemini-4-neon-low' : 'gemini-3.8-flash-low';
    }
    if (!isSwarm && !['inherit', 'flash_lite', 'flash', 'pro'].includes(reqLower)) {
      return routeTaskToModel({ prompt, role: kind, type: kind, requestedModel: rawReq }).subagentModel;
    }
    return undefined;
  }

  const isCoder = kind === 'builder' || kind === 'self';
  if (isCoder && (norm === 'flash_lite' || norm === 'haiku' || norm === 'neon-low')) {
    if (!isSwarm) return 'flash';
    return reqLower.includes('neon') ? 'gemini-4-neon-high' : 'gemini-3.8-flash-high';
  }
  if (norm === 'fable') return isSwarm ? 'claude-opus-5-5-high' : 'pro';

  // On invoke_subagent, map remaining non-enum model names (e.g. gemini-4-neon-high) to valid subagent enum tiers.
  if (!isSwarm && !['inherit', 'flash_lite', 'flash', 'pro'].includes(reqLower)) {
    return routeTaskToModel({ prompt, role: kind, type: kind, requestedModel: rawReq }).subagentModel;
  }
  return undefined;
}

/**
 * Nesting level: 1 for a helper spawned by Main, 2 for a sub-helper, 3+ disallowed.
 */
export function levelOf(list, parentId) {
  let level = 1;
  let p = parentId;
  for (let hop = 0; p !== undefined && hop < 10; hop++) {
    level += 1;
    p = list.find((a) => a.id === p)?.parentId;
  }
  return level;
}

/**
 * Checks whether spawning under `parentId` violates sub-master depth or concurrency limits.
 */
export function spawnLimit(list, parentId, parentType) {
  if (parentType && READERS.has(parentType)) {
    return `SENTRY: ${parentType} is a read-only/review helper and cannot start helpers of its own. Report findings up instead.`;
  }
  if (levelOf(list, parentId) > 2) {
    return 'SENTRY: nesting limit. Agents go two levels deep at most (master -> helper -> sub-helper): a sub-helper does its piece itself.';
  }
  if (parentId !== undefined && list.filter((a) => a.parentId === parentId && a.status === 'running').length >= 3) {
    return 'SENTRY: at most 3 helpers run at once under one agent. Wait for one to finish, or do this piece yourself.';
  }
  return undefined;
}

/**
 * Concise sub-master coordination brief appended to code-writing helpers.
 */
export function helperBrief(level, assignedModel = '') {
  return [
    `SENTRY (the user's coordination rules), for this helper at level ${level} of 2:`,
    level < 2
      ? '- If your piece splits into independent parts with their own files (an M or L piece), you may run it as a sub-master: plan in a few lines, start up to 3 helpers at once, fit and test their work, then report up. Do an S piece yourself.'
      : '- You are at the deepest level: do your piece yourself and start no helpers.',
    '- Model per helper: searching/reading: flash_lite (swarm: gemini-4-neon-low/3.8-flash-low); routine code: flash; flagship/hard reasoning: pro (swarm: gemini-4-neon-high/xhigh/opus). Never flash_lite for writing code.',
    ...(assignedModel ? [`- SENTRY Assigned Model Profile: ${assignedModel}`] : []),
    '- Briefs down are short (goal, files, done when). Your report is at most 150 words: Changed / Tested / Open issues. Never ask the user; report blockers up.',
    '- The same error twice: change approach. Keep tool outputs small (line ranges, filtered command output).',
  ].join('\n');
}

export function newWasteState() {
  return { reads: {}, writes: {}, fails: {}, ctxNudged: false, pendingMain: [] };
}

const wpath = (p) => String(p ?? '').replace(/\\/g, '/').toLowerCase();

const clock = (t) => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
};

const kTokens = (n) => (n === undefined ? '?' : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/**
 * Checks a completed tool call for common token waste:
 * - re-reading an unchanged file range
 * - repeating the exact same failing call (2x / 4x)
 * - huge raw tool outputs (> 20k chars / ~5k tokens)
 */
export function wasteCheck(st, call) {
  const hits = [];
  const args = call.args ?? {};
  const path =
    typeof args.Path === 'string'
      ? args.Path
      : typeof args.file_path === 'string'
        ? args.file_path
        : typeof args.AbsolutePath === 'string'
          ? args.AbsolutePath
          : typeof args.TargetFile === 'string'
            ? args.TargetFile
            : undefined;
  const cmd =
    typeof args.CommandLine === 'string'
      ? clean(args.CommandLine)
      : typeof args.command === 'string'
        ? clean(args.command)
        : undefined;
  const textLen = typeof call.textLen === 'number' ? call.textLen : String(call.text ?? '').length;
  const tokens = Math.round(textLen / 4);
  const what = cmd ?? (path ? wpath(path) : JSON.stringify(args).slice(0, 300));
  const failKey = `${call.agent}|${call.tool}|${cmd ?? JSON.stringify(args).slice(0, 2000)}`;

  if (call.isError) {
    const n = (st.fails[failKey] ?? 0) + 1;
    st.fails[failKey] = n;
    if (n === 2 || n === 4) {
      hits.push({
        kind: 'retry',
        nudge: `SENTRY: this ${call.tool} call has now failed ${n} times the same way. Don't run it again unchanged: read the error and change the approach.`,
        notice: `${call.tool} failed ${n}× the same way: ${clip(what, 80)}`,
        tokens,
      });
    }
    return hits;
  }

  delete st.fails[failKey];

  if (
    path &&
    ['edit_file', 'write_file', 'replace_file_content', 'multi_replace_file_content', 'write_to_file', 'Edit', 'Write', 'NotebookEdit', 'MultiEdit'].includes(
      call.tool,
    )
  ) {
    st.writes[wpath(path)] = call.at;
  }

  if (path && (call.tool === 'read_file' || call.tool === 'view_file' || call.tool === 'Read')) {
    const rStart = args.StartLine ?? args.offset ?? '';
    const rEnd = args.EndLine ?? args.limit ?? '';
    const rByte = args.ByteOffset ?? '';
    const key = `${call.agent}|${wpath(path)}|${String(rStart)}|${String(rEnd)}|${String(rByte)}`;
    const before = st.reads[key];
    const wrote = st.writes[wpath(path)] ?? 0;
    if (before !== undefined && before > wrote) {
      hits.push({
        kind: 'reread',
        nudge: `SENTRY: you already read ${baseName(path)} (same range) at ${clock(before)}, and no edit_file or write_file touched it since. Reuse what you read unless a command changed it.`,
        notice: `read ${baseName(path)} again, unchanged since ${clock(before)}`,
        tokens,
      });
    }
    st.reads[key] = call.at;
  }

  if (
    textLen > WASTE_BIG &&
    !['invoke_subagent', 'swarm', 'run_workflow', 'Agent', 'Task'].includes(call.tool)
  ) {
    hits.push({
      kind: 'big',
      nudge: `SENTRY: that ${call.tool} result was about ${kTokens(tokens)} tokens. Next time use line ranges (StartLine/EndLine), grep/rg, or head/tail filters instead of taking it whole.`,
      notice: `${call.tool} returned ~${kTokens(tokens)} tokens: ${clip(what, 60)}`,
      tokens,
    });
  }

  return hits;
}

/**
 * Emits a context warning once per climb past 70% (resets below 60%).
 */
export function contextNudge(st, percent, ctxTokens = 0) {
  const pct = Number.isFinite(percent) ? percent : 0;
  const tok = Number.isFinite(ctxTokens) ? ctxTokens : 0;
  if (pct === 0 && tok === 0) return undefined;
  if (pct < 30 && tok < 120_000) {
    st.ctxStage = 0;
    st.ctxNudged = false;
    return undefined;
  }
  const stage = st.ctxStage ?? (st.ctxNudged ? 2 : 0);
  const estTok = tok || Math.round((pct / 100) * 1_000_000);
  if (tok >= 350_000 || pct >= 65) {
    if (stage >= 2) return undefined;
    st.ctxStage = 2;
    st.ctxNudged = true;
    return `SENTRY Token Saver (HIGH CONTEXT ~${kTokens(estTok)} tok): Stop running multi-step exploration in Main's heavy context. Delegate remaining lookups/checks to a flash_lite / flash subagent, keep tool outputs small, and recommend /compact to the user.`;
  }
  if (tok >= 150_000 || pct >= 35) {
    if (stage >= 1) return undefined;
    st.ctxStage = 1;
    return `SENTRY Token Saver: Context is at ~${kTokens(estTok)} tokens (${Math.round(pct)}%). Every solo tool step re-sends this entire context. To save tokens: batch shell commands, always pass StartLine/EndLine to read_file, and delegate multi-step searches or builds to Explore (flash_lite) or builder (flash) subagents (which run in a fresh ~2k-token context).`;
  }
  return undefined;
}

const SIZE_RANK = { S: 0, M: 1, L: 2 };

export function sizeIn(text) {
  const m = String(text ?? '').match(/\bSize\b\s*\**\s*[:=]\s*\**\s*(S|M|L)\b/);
  return m ? m[1] : undefined;
}

export function actualSize(e) {
  const steps = (e.mainSteps ?? 0) + (e.agentSteps ?? 0);
  if ((e.agents ?? 0) >= 3 || steps >= 60) return 'L';
  if ((e.agents ?? 0) === 0 && steps <= 25) return 'S';
  return 'M';
}

export function sizingStats(entries) {
  const sized = entries.filter((e) => e.size !== undefined);
  return {
    sized: sized.length,
    under: sized.filter((e) => SIZE_RANK[e.size] < SIZE_RANK[actualSize(e)]).length,
    over: sized.filter((e) => SIZE_RANK[e.size] - SIZE_RANK[actualSize(e)] >= 2).length,
  };
}

export function sizingNote(entries) {
  const s = sizingStats(entries);
  if (s.sized < 5) return undefined;
  if (s.under >= 3 && s.under / s.sized >= 0.3) {
    return `SENTRY's sizing check: in the last week, ${s.under} of ${s.sized} tasks turned out bigger than you sized them. When unsure between two sizes, pick the bigger one, and plan helpers for it from the start.`;
  }
  if (s.over >= 3 && s.over / s.sized >= 0.3) {
    return `SENTRY's sizing check: in the last week, ${s.over} of ${s.sized} tasks you called L were small. Keep L for work that truly splits into independent pieces.`;
  }
  return undefined;
}

const usd = (n) => (n === undefined ? '$?' : n > 0 && n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const duration = (ms) => {
  const s = Math.max(0, Math.round((ms ?? 0) / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}m${s % 60}s` : `${s}s`;
};
const two = (n) => String(n).padStart(2, '0');
const addTo = (into, from) => {
  for (const [k, v] of Object.entries(from ?? {})) into[k] = (into[k] ?? 0) + v;
};
const shareOf = (part, whole) => `${whole > 0 ? Math.round((100 * part) / whole) : 0}%`;

export function recapText(entries, dayLabel) {
  if (entries.length === 0) return `No finished prompts logged for ${dayLabel}.`;
  const sorted = [...entries].sort((a, b) => a.at - b.at);
  const total = sorted.reduce((n, e) => n + (e.durationMs ?? 0), 0);
  const cost = sorted.reduce((n, e) => n + (e.costUsd ?? 0), 0);
  const failed = sorted.reduce((n, e) => n + (e.failed ?? 0), 0);
  const files = new Set(sorted.flatMap((e) => e.files ?? []));
  const byProject = new Map();
  for (const e of sorted) byProject.set(e.project, [...(byProject.get(e.project) ?? []), e]);
  const out = [
    `**Recap for ${dayLabel}:** ${plural(sorted.length, 'prompt')} in ${plural(byProject.size, 'project')}, ${duration(total)} of agent time, ${plural(files.size, 'file')} changed${cost > 0 ? `, about ${usd(cost)} at API prices` : ''}${failed > 0 ? `, ${failed} failed or stopped helper${failed === 1 ? '' : 's'}` : ''}.`,
  ];
  for (const [project, list] of byProject) {
    out.push('', `**${project}** (${plural(list.length, 'prompt')})`);
    for (const e of list.slice(-12)) {
      const d = new Date(e.at);
      const extras = [
        duration(e.durationMs),
        e.files?.length ? plural(e.files.length, 'file') : '',
        e.agents ? plural(e.agents, 'helper') : '',
        e.failed ? `${e.failed} failed` : '',
      ].filter(Boolean);
      out.push(`- ${two(d.getHours())}:${two(d.getMinutes())} · "${clip(e.prompt, 70)}" · ${extras.join(' · ')}`);
    }
    if (list.length > 12) out.push(`- … and ${list.length - 12} earlier`);
  }
  return out.join('\n');
}

export function efficiencyReport(entries, days) {
  if (entries.length === 0) return `No finished prompts logged in the last ${plural(days, 'day')}.`;
  const cost = entries.reduce((n, e) => n + (e.costUsd ?? 0), 0);
  const tokens = entries.reduce((n, e) => n + (e.tokens ?? 0), 0);
  const byModel = {};
  const byHelper = {};
  const helperCount = {};
  for (const e of entries) {
    addTo(byModel, e.byModel);
    addTo(byHelper, e.byHelper);
    addTo(helperCount, e.helperCount);
  }
  const rates = entries.map((e) => e.cacheRate).filter((r) => r !== undefined);
  const cache = rates.length > 0 ? Math.round(rates.reduce((a, b) => a + b, 0) / rates.length) : undefined;
  const wasteTokens = entries.reduce((n, e) => n + (e.wasteTokens ?? 0), 0);
  const wasteCount = entries.reduce((n, e) => n + (e.wasteCount ?? 0), 0);
  const guarded = entries.reduce((n, e) => n + (e.guarded ?? 0), 0);

  const out = [
    `**SENTRY report, last ${plural(days, 'day')}:** ${plural(entries.length, 'prompt')}, about ${usd(cost)} est. (${usd(cost / entries.length)} a prompt), ${kTokens(tokens)} tokens${cache !== undefined ? `, ${cache}% cached` : ''}.`,
  ];
  const models = Object.entries(byModel).sort((a, b) => b[1] - a[1]);
  const modelTotal = models.reduce((n, [, v]) => n + v, 0);
  if (models.length > 0) {
    out.push('', `**By model:** ${models.map(([m, v]) => `${m} ${usd(v)} (${shareOf(v, modelTotal)})`).join(' · ')}`);
  }
  const helpers = Object.entries(byHelper).sort((a, b) => b[1] - a[1]);
  if (helpers.length > 0) {
    out.push(`**By who:** ${helpers.map(([h, v]) => `${h} ${usd(v)}${helperCount[h] ? ` (${helperCount[h]}×)` : ''}`).join(' · ')}`);
  }
  const bySize = ['S', 'M', 'L'].map((s) => {
    const list = entries.filter((e) => (e.size ?? actualSize(e)) === s);
    return { s, n: list.length, avg: list.length ? list.reduce((n, e) => n + (e.costUsd ?? 0), 0) / list.length : 0 };
  });
  out.push(`**By size:** ${bySize.map((b) => `${b.s} ${b.n}× avg ${usd(b.avg)}`).join(' · ')}`);

  const sizing = sizingStats(entries);
  if (sizing.sized > 0) {
    out.push(`**Sizing:** ${sizing.sized} sized; ${sizing.under} turned out bigger than sized, ${sizing.over} far smaller.`);
  }
  if (wasteCount > 0 || guarded > 0) {
    out.push(
      `**Caught:** ${plural(wasteCount, 'waste nudge')} (~${kTokens(wasteTokens)} tokens)${guarded > 0 ? `, ${plural(guarded, 'helper')} moved to the rules' model` : ''}.`,
    );
  }
  const top = [...entries]
    .sort((a, b) => (b.costUsd ?? 0) - (a.costUsd ?? 0))
    .slice(0, 3)
    .filter((e) => (e.costUsd ?? 0) > 0);
  if (top.length > 0) {
    out.push('', '**Costliest prompts:**');
    for (const e of top) {
      out.push(
        `- ${usd(e.costUsd ?? 0)} · ${e.project} · "${clip(e.prompt, 60)}" · ${e.size ?? actualSize(e)}, ${plural((e.mainSteps ?? 0) + (e.agentSteps ?? 0), 'step')}, ${plural(e.agents ?? 0, 'helper')}`,
      );
    }
  }
  const tips = [];
  const pricey = (byModel.pro ?? 0) + (byModel.opus ?? 0) + (byModel.fable ?? 0);
  if (modelTotal > 0 && pricey / modelTotal >= 0.5) {
    tips.push(`${shareOf(pricey, modelTotal)} of estimated spend is on Pro/Opus. Routine tasks and helpers work well on Flash.`);
  }
  const explore = (byHelper.Explore ?? 0) + (byHelper.research ?? 0);
  const helperSpend = helpers.filter(([h]) => h !== 'Main').reduce((n, [, v]) => n + v, 0);
  if (helperSpend > 0 && explore / helperSpend >= 0.4 && (helperCount.Explore ?? 0) + (helperCount.research ?? 0) >= 5) {
    tips.push(`Search helpers take ${shareOf(explore, helperSpend)} of helper spend. Ask for locations and facts rather than whole files.`);
  }
  if (cache !== undefined && cache < 60) {
    tips.push(`The prompt cache served only ${cache}% of input. Keeping one focus per chat and avoiding mid-session rule edits improves cache reuse.`);
  }
  if (tokens > 0 && wasteTokens / tokens >= 0.05) {
    tips.push(`About ${shareOf(wasteTokens, tokens)} of tokens went to waste SENTRY caught (re-reads, retries, huge outputs). Line ranges and targeted searches keep results small.`);
  }
  const small = bySize.find((b) => b.s === 'S');
  if (small && small.n >= 3 && small.avg >= 0.5) {
    tips.push(`Small tasks average ${usd(small.avg)}. Starting a fresh short conversation for quick fixes keeps context small.`);
  }
  const note = sizingNote(entries);
  if (note) tips.push(note.replace(/^(SENTRY|Muka)'s sizing check: /, 'Sizing: '));

  out.push('', tips.length > 0 ? '**Suggestions:**' : '**Suggestions:** none: nothing stands out.');
  for (const t of tips) out.push(`- ${t}`);
  return out.join('\n');
}
