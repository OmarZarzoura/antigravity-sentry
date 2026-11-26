/**
 * Antigravity transcript parser, token/cache/cost estimator, diff formatter,
 * step labeler, and PLAN.md progress parser.
 */

import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { baseName, clean, clip } from './shell.mjs';
import { shortModel } from './rules.mjs';

const DIFF_LINES = 60;
const DIFF_LINE_CHARS = 300;
const LABEL_MAX = 80;

// Approximate API prices per 1M tokens [freshInput, output, cacheRead].
const PRICES = {
  pro: [1.25, 10.0, 0.31],
  neon: [1.25, 10.0, 0.31],
  flash: [0.15, 0.6, 0.0375],
  flash_lite: [0.075, 0.3, 0.01875],
  fable: [8.0, 40.0, 0.2],
  opus: [4.0, 20.0, 0.2],
  sonnet: [2.0, 10.0, 0.1],
  haiku: [0.1, 0.5, 0.01],
};

const CTX_WINDOWS = {
  pro: 1_000_000,
  neon: 1_000_000,
  flash: 1_000_000,
  flash_lite: 1_000_000,
  fable: 200_000,
  opus: 200_000,
  sonnet: 200_000,
  haiku: 200_000,
};

export function modelFamily(model) {
  const m = shortModel(model);
  if (m in PRICES) return m;
  const raw = String(model ?? '').toLowerCase();
  if (raw.includes('neon')) return 'neon';
  if (raw.includes('hydrogen') || raw.includes('argon') || raw.includes('orchestrator') || (raw.includes('gemini') && raw.includes('pro'))) return 'pro';
  if (raw.includes('flash-lite') || raw.includes('flash_lite')) return 'flash_lite';
  if (raw.includes('flash') || raw.includes('gpt-oss') || raw.includes('120b')) return 'flash';
  return 'pro';
}

export function contextWindowFor(model) {
  return CTX_WINDOWS[modelFamily(model)] ?? 1_000_000;
}

export function estimateUsd(usage, model) {
  if (!usage) return 0;
  const f = modelFamily(model);
  const [i, o, r] = PRICES[f] ?? PRICES.pro;
  return ((usage.input ?? 0) * i + (usage.output ?? 0) * o + (usage.cacheRead ?? 0) * r) / 1e6;
}

export function cacheRate(usage) {
  if (!usage) return undefined;
  const totalIn = (usage.input ?? 0) + (usage.cacheRead ?? 0);
  return totalIn > 0 ? Math.round(((usage.cacheRead ?? 0) / totalIn) * 100) : undefined;
}

export function totalTokens(usage) {
  if (!usage) return 0;
  return (usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheRead ?? 0);
}

export function addUsage(a, b) {
  if (!a) return b;
  if (!b) return a;
  return {
    input: (a.input ?? 0) + (b.input ?? 0),
    output: (a.output ?? 0) + (b.output ?? 0),
    cacheRead: (a.cacheRead ?? 0) + (b.cacheRead ?? 0),
  };
}

export function unquoteArg(v) {
  if (typeof v !== 'string') return v == null ? '' : String(v);
  const s = v.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      return String(JSON.parse(s));
    } catch {
      return s.slice(1, -1);
    }
  }
  return s;
}

export function normalizeArgs(args) {
  if (!args || typeof args !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(args)) {
    out[k] = typeof v === 'string' ? unquoteArg(v) : v;
  }
  return out;
}

/**
 * Generates a concise human-readable label for a tool call.
 */
export function stepLabel(tool, rawArgs = {}) {
  const args = normalizeArgs(rawArgs);
  const path =
    args.Path || args.AbsolutePath || args.TargetFile || args.file_path || args.notebook_path || '';
  const summary = args.toolSummary || args.toolAction;
  let label;

  switch (tool) {
    case 'read_file':
    case 'view_file':
    case 'Read':
      label = path ? `Read ${baseName(path)}` : 'Read';
      break;
    case 'edit_file':
    case 'replace_file_content':
    case 'multi_replace_file_content':
    case 'Edit':
      label = path ? `Edit ${baseName(path)}` : 'Edit';
      break;
    case 'write_file':
    case 'write_to_file':
    case 'Write':
      label = path ? `Write ${baseName(path)}` : 'Write';
      break;
    case 'run_command':
    case 'Bash':
    case 'PowerShell': {
      const desc = clean(summary || args.description || args.CommandLine || args.command || '');
      label = desc ? `Cmd: ${desc}` : 'run_command';
      break;
    }
    case 'invoke_subagent':
    case 'Agent': {
      const what = clean(args.Role || args.TypeName || args.description || args.subagent_type || '');
      label = what ? `Subagent: ${what}` : 'invoke_subagent';
      break;
    }
    case 'swarm': {
      const act = clean([args.action, args.name, args.title].filter(Boolean).join(' '));
      label = act ? `Swarm: ${act}` : 'swarm';
      break;
    }
    case 'search_web':
    case 'WebSearch':
      label = args.query ? `Search "${clean(args.query)}"` : 'search_web';
      break;
    case 'code_search':
    case 'grep_search':
    case 'Grep':
      label = args.Query || args.pattern ? `Search "${clean(args.Query || args.pattern)}"` : tool;
      break;
    case 'call_mcp_tool':
      label = args.ToolName ? `${clean(args.ToolName)} (MCP)` : 'call_mcp_tool';
      break;
    default: {
      if (summary) label = clean(summary);
      else if (String(tool).startsWith('mcp__')) {
        const parts = String(tool).split('__');
        label = parts.length >= 3 ? `${parts[parts.length - 1]} (MCP)` : clean(tool);
      } else {
        label = clean(tool);
      }
    }
  }
  return clip(label, LABEL_MAX);
}

const codeLine = (s) =>
  clip(
    // eslint-disable-next-line no-control-regex
    String(s ?? '').replace(/\r$/, '').replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, ''),
    DIFF_LINE_CHARS,
  );

/**
 * Formats unified diff hunks from edit_file / write_file arguments.
 */
export function editDiff(tool, rawArgs = {}) {
  const args = normalizeArgs(rawArgs);
  const text = (v) => (typeof v === 'string' ? v : '');
  let before = [];
  let after = [];

  if (tool === 'edit_file' || tool === 'replace_file_content' || tool === 'Edit') {
    before = text(args.Target ?? args.TargetContent ?? args.old_string).split('\n');
    after = text(args.Replacement ?? args.ReplacementContent ?? args.new_string).split('\n');
  } else if (tool === 'write_file' || tool === 'write_to_file' || tool === 'Write') {
    after = text(args.Content ?? args.CodeContent ?? args.content).split('\n');
  } else {
    return undefined;
  }

  if (before.length === 1 && before[0] === '') before = [];
  if (after.length === 1 && after[0] === '') after = [];
  const isCut = before.length + after.length > DIFF_LINES;
  const keepBefore = before.slice(0, Math.min(before.length, Math.ceil(DIFF_LINES / 2)));
  const keepAfter = after.slice(0, DIFF_LINES - keepBefore.length);
  const header = `@@ -${keepBefore.length ? 1 : 0},${keepBefore.length} +${keepAfter.length ? 1 : 0},${keepAfter.length} @@`;
  const lines = [header, ...keepBefore.map((l) => `-${codeLine(l)}`), ...keepAfter.map((l) => `+${codeLine(l)}`)];
  return { diff: lines.join('\n'), isCut };
}

/**
 * Extracts checklist progress items from PLAN.md Markdown checkboxes.
 */
export function parsePlanMarkdown(markdown) {
  const items = [];
  for (const line of String(markdown ?? '').split('\n')) {
    const m = line.match(/^\s*[-*]\s*\[([ xX/~])\]\s+(.+)$/);
    if (!m) continue;
    const mark = m[1].toLowerCase();
    const status = mark === 'x' ? 'completed' : mark === '/' || mark === '~' ? 'in_progress' : 'pending';
    items.push({ content: clip(clean(m[2]), 80), status });
    if (items.length >= 40) break;
  }
  return items.length > 0 ? items : undefined;
}

export function planBudget(text) {
  const m = String(text ?? '').match(/^\s*[-*]?\s*Budget:\s*\$?\s*(\d+(?:\.\d+)?)/im);
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function planProgress(plan) {
  if (!plan || plan.length === 0) return undefined;
  return {
    done: plan.filter((i) => i.status === 'completed').length,
    total: plan.length,
    current: plan.find((i) => i.status === 'in_progress')?.content,
  };
}

/**
 * Parses an Antigravity transcript.jsonl file to compute exact turn/session token totals,
 * latest context tokens, last tool output length, declared task size, and spawned subagent IDs.
 */
export function parseTranscript(transcriptPath, modelHint = 'pro') {
  if (!transcriptPath || !existsSync(transcriptPath)) {
    return {
      usage: undefined,
      turnUsage: undefined,
      ctxTokens: undefined,
      ctxWindow: contextWindowFor(modelHint),
      ctxPercent: undefined,
      lastGenericLen: 0,
      lastGenericText: '',
      lastPlannerText: '',
      lastStepStatus: undefined,
      lastStepError: undefined,
      lastActivity: undefined,
      isWorking: false,
      stepCount: 0,
      turnStartedAt: undefined,
      turnEndedAt: undefined,
      spawnedIds: [],
    };
  }

  const TAIL_BYTES = 1_572_864;
  let fsize = 0;
  try {
    fsize = statSync(transcriptPath).size;
  } catch {
    return null;
  }

  let raw = '';
  let fastMode = false;
  try {
    if (fsize > 2 * 1024 * 1024) {
      fastMode = true;
      const fd = openSync(transcriptPath, 'r');
      try {
        const readLen = Math.min(fsize, TAIL_BYTES);
        const buf = Buffer.allocUnsafe(readLen);
        readSync(fd, buf, 0, readLen, fsize - readLen);
        const chunk = buf.toString('utf-8');
        const firstNl = fsize > TAIL_BYTES ? chunk.indexOf('\n') : -1;
        raw = firstNl >= 0 ? chunk.slice(firstNl + 1) : chunk;
      } finally {
        closeSync(fd);
      }
    } else {
      raw = readFileSync(transcriptPath, 'utf-8');
    }
  } catch {
    return null;
  }

  const lines = raw.split('\n').filter((l) => l.trim());
  const sessionUsage = { input: 0, output: 0, cacheRead: 0 };
  let turnUsage = { input: 0, output: 0, cacheRead: 0 };
  let lastPlanner = null;
  let lastGenericText = '';
  let lastStep = null;
  let turnStartedAt;
  let turnEndedAt;
  let stepCount = 0;
  let lastUserIdx = -1;
  let newestUserStepIdx = -1;
  const spawnedIds = [];
  const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

  const parsed = [];
  for (const line of lines) {
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj === 'object') parsed.push(obj);
    } catch {
      // Torn trailing line during concurrent write; ignore safely.
    }
  }

  if (fastMode) {
    // Lightweight chunked regex scan across large (>2MB) files avoids parsing 20k+ historical JSON objects.
    const fd = openSync(transcriptPath, 'r');
    try {
      const chunkBuf = Buffer.allocUnsafe(1_048_576);
      let pos = 0;
      let carry = '';
      while (pos < fsize) {
        const n = readSync(fd, chunkBuf, 0, chunkBuf.length, pos);
        if (n <= 0) break;
        pos += n;
        const text = carry + chunkBuf.toString('utf-8', 0, n);
        const lastNl = pos < fsize ? text.lastIndexOf('\n') : text.length;
        const slice = lastNl >= 0 ? text.slice(0, lastNl) : text;
        carry = lastNl >= 0 ? text.slice(lastNl + 1) : '';
        for (const m of slice.matchAll(/"input_tokens":(\d+)/g)) sessionUsage.input += Number(m[1]) || 0;
        for (const m of slice.matchAll(/"output_tokens":(\d+)/g)) sessionUsage.output += Number(m[1]) || 0;
        for (const m of slice.matchAll(/"cache_read_tokens":(\d+)/g)) sessionUsage.cacheRead += Number(m[1]) || 0;
        if (slice.includes('Created the following subagent') && slice.includes('"GENERIC"')) {
          for (const sl of slice.split('\n')) {
            if (!sl.includes('Created the following subagent') || !sl.includes('"GENERIC"')) continue;
            try {
              const obj = JSON.parse(sl);
              if (obj?.type === 'GENERIC' && String(obj.content ?? '').trimStart().startsWith('Created the following subagent')) {
                for (const id of String(obj.content).match(UUID_RE) ?? []) {
                  if (!spawnedIds.includes(id)) spawnedIds.push(id);
                }
              }
            } catch {
              // Ignore malformed line.
            }
          }
        }
      }
      if (carry) {
        for (const m of carry.matchAll(/"input_tokens":(\d+)/g)) sessionUsage.input += Number(m[1]) || 0;
        for (const m of carry.matchAll(/"output_tokens":(\d+)/g)) sessionUsage.output += Number(m[1]) || 0;
        for (const m of carry.matchAll(/"cache_read_tokens":(\d+)/g)) sessionUsage.cacheRead += Number(m[1]) || 0;
      }
    } finally {
      closeSync(fd);
    }
    for (let i = 0; i < parsed.length; i++) {
      const s = parsed[i];
      if (s.type === 'USER_INPUT' && s.source === 'USER_EXPLICIT') {
        lastUserIdx = i;
        if (Number.isFinite(s.step_index)) newestUserStepIdx = s.step_index;
      }
    }
  } else {
    for (let i = 0; i < parsed.length; i++) {
      const s = parsed[i];
      if (s.type === 'USER_INPUT' && s.source === 'USER_EXPLICIT') {
        lastUserIdx = i;
        if (Number.isFinite(s.step_index)) newestUserStepIdx = s.step_index;
      }
      if (s.type === 'PLANNER_RESPONSE') {
        sessionUsage.input += Number(s.input_tokens) || 0;
        sessionUsage.output += Number(s.output_tokens) || 0;
        sessionUsage.cacheRead += Number(s.cache_read_tokens) || 0;
      }
    }
  }

  const turnSlice = lastUserIdx >= 0 ? parsed.slice(lastUserIdx) : parsed;
  for (let i = 0; i < turnSlice.length; i++) {
    const s = turnSlice[i];
    const ts = s.created_at ? Date.parse(s.created_at) : NaN;
    if (i === 0 && Number.isFinite(ts)) turnStartedAt = ts;
    if (Number.isFinite(ts)) turnEndedAt = ts;

    if (s.type === 'PLANNER_RESPONSE') {
      lastPlanner = s;
      turnUsage.input += Number(s.input_tokens) || 0;
      turnUsage.output += Number(s.output_tokens) || 0;
      turnUsage.cacheRead += Number(s.cache_read_tokens) || 0;
      if (Array.isArray(s.tool_calls)) {
        stepCount += s.tool_calls.length;
      }
    } else if (s.type === 'GENERIC') {
      lastGenericText = typeof s.content === 'string' ? s.content : '';
      const prev = turnSlice[i - 1];
      if (
        prev?.type === 'PLANNER_RESPONSE' &&
        Array.isArray(prev.tool_calls) &&
        prev.tool_calls.some((tc) => tc.name === 'invoke_subagent')
      ) {
        const matches = lastGenericText.match(UUID_RE) ?? [];
        for (const id of matches) {
          if (!spawnedIds.includes(id)) spawnedIds.push(id);
        }
      }
    }
    lastStep = s;
  }

  // Also scan earlier steps in the session for spawned subagent UUIDs.
  for (let i = 0; i < parsed.length; i++) {
    const s = parsed[i];
    if (s.type === 'GENERIC' && i > 0) {
      const prev = parsed[i - 1];
      if (
        prev?.type === 'PLANNER_RESPONSE' &&
        Array.isArray(prev.tool_calls) &&
        prev.tool_calls.some((tc) => tc.name === 'invoke_subagent')
      ) {
        const matches = String(s.content ?? '').match(UUID_RE) ?? [];
        for (const id of matches) {
          if (!spawnedIds.includes(id)) spawnedIds.push(id);
        }
      }
    }
  }

  let ctxTokens;
  let lastTurnUsage;
  if (lastPlanner) {
    const inp = Number(lastPlanner.input_tokens) || 0;
    const cr = Number(lastPlanner.cache_read_tokens) || 0;
    const out = Number(lastPlanner.output_tokens) || 0;
    ctxTokens = inp + cr + out;
    lastTurnUsage = { input: inp, output: out, cacheRead: cr };
  }
  const ctxWindow = contextWindowFor(modelHint);
  const ctxPercent = ctxTokens !== undefined && ctxWindow > 0 ? Math.min(100, Math.round((ctxTokens / ctxWindow) * 100)) : undefined;

  let isWorking = false;
  if (lastStep) {
    if (lastStep.type === 'USER_INPUT' || lastStep.type === 'GENERIC') isWorking = true;
    else if (lastStep.type === 'PLANNER_RESPONSE' && Array.isArray(lastStep.tool_calls) && lastStep.tool_calls.length > 0) {
      isWorking = true;
    }
  }

  let lastActivity;
  if (lastPlanner?.tool_calls?.length) {
    const tc = lastPlanner.tool_calls[lastPlanner.tool_calls.length - 1];
    lastActivity = stepLabel(tc.name, tc.args ?? {});
  } else if (typeof lastPlanner?.thinking === 'string') {
    const hs = [...lastPlanner.thinking.matchAll(/(?:^|\n)\s*\*\*([^*\n]{3,96})\*\*\s*(?=\n|$)/g)];
    if (hs.length) lastActivity = clean(hs[hs.length - 1][1]);
  }

  return {
    usage: sessionUsage,
    turnUsage,
    lastTurnUsage,
    ctxTokens,
    ctxWindow,
    ctxPercent,
    lastGenericLen: lastGenericText.length,
    lastGenericText,
    lastPlannerText: typeof lastPlanner?.content === 'string' ? lastPlanner.content : '',
    lastStepStatus: lastStep?.status,
    lastStepError: typeof lastStep?.error === 'string' ? lastStep.error : undefined,
    lastActivity,
    isWorking,
    stepCount,
    turnStartedAt,
    turnEndedAt: isWorking ? undefined : turnEndedAt,
    newestUserStepIdx,
    spawnedIds,
    mtimeMs: (() => {
      try {
        return statSync(transcriptPath).mtimeMs;
      } catch {
        return 0;
      }
    })(),
  };
}

/**
 * Resolves the `<appData>` root directory from a transcriptPath
 * (e.g., `<appData>/brain/<convId>/.system_generated/logs/transcript.jsonl`).
 */
export function appDataFromTranscript(transcriptPath) {
  if (!transcriptPath) return undefined;
  const normalized = String(transcriptPath).replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/brain/');
  return idx > 0 ? normalized.slice(0, idx) : undefined;
}

export function transcriptPathFor(appData, convId) {
  if (!appData || !convId) return undefined;
  return join(appData, 'brain', convId, '.system_generated', 'logs', 'transcript.jsonl');
}
