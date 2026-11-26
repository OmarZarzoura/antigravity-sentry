/**
 * Atomic JSON store for Muka configuration, per-conversation state, and 14-day prompt logs.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newWasteState } from './rules.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = resolve(__dirname, '..');

export const LOG_DAYS_KEPT = 14;
export const LOG_ENTRIES_KEPT = 300;
export const STEPS_KEPT = 100;
export const ACTIVITY_KEPT = 200;
export const NOTICES_KEPT = 30;
export const CHANGES_KEPT = 200;
export const EDITS_KEPT = 3;

export const DEFAULT_CONFIG = {
  enabled: true,
  smart: true,
  guard: false,
  pings: true,
  motion: true,
  nudges: true,
  models: true,
  memCache: true,
  budget: null,
};

export function resolveDataDir({ pluginData, appData } = {}) {
  if (process.env.MUKA_DATA_DIR) return resolve(process.env.MUKA_DATA_DIR);
  const pd = pluginData || process.env.PLUGIN_DATA;
  if (pd) return resolve(pd);
  if (appData) {
    const pointer = join(appData, 'plugin_data', 'muka', 'pointer.json');
    if (existsSync(pointer)) {
      try {
        const parsed = JSON.parse(readFileSync(pointer, 'utf-8'));
        if (parsed?.dataDir && existsSync(parsed.dataDir)) return resolve(parsed.dataDir);
      } catch {
        // Ignore corrupt pointer.
      }
    }
    return join(appData, 'plugin_data', 'muka');
  }
  return join(PLUGIN_ROOT, '.muka-data');
}

export function ensureDataPointer(dataDir, appData) {
  if (!dataDir || !appData) return;
  const canonical = resolve(join(appData, 'plugin_data', 'muka'));
  if (resolve(dataDir) === canonical) return;
  try {
    mkdirSync(canonical, { recursive: true });
    writeJsonAtomic(join(canonical, 'pointer.json'), { dataDir: resolve(dataDir) });
  } catch {
    // Best effort.
  }
}

export function readJsonSafe(filePath, fallback) {
  if (!filePath || !existsSync(filePath)) return fallback;
  try {
    return JSON.parse(readFileSync(filePath, 'utf-8'));
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = `${JSON.stringify(value, null, 2)}\n`;
  writeFileSync(tmp, payload, 'utf-8');
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      renameSync(tmp, filePath);
      return;
    } catch {
      if (attempt === 2) {
        try {
          writeFileSync(filePath, payload, 'utf-8');
        } finally {
          try {
            rmSync(tmp, { force: true });
          } catch {
            // Ignore cleanup failure.
          }
        }
      }
    }
  }
}

export function readConfig(dataDir) {
  const cfg = readJsonSafe(join(dataDir, 'config.json'), {});
  return { ...DEFAULT_CONFIG, ...(cfg && typeof cfg === 'object' ? cfg : {}) };
}

export function writeConfig(dataDir, patch) {
  const next = { ...readConfig(dataDir), ...patch };
  writeJsonAtomic(join(dataDir, 'config.json'), next);
  return next;
}

export function newConversationState(conversationId = 'session') {
  return {
    conversationId,
    updatedAt: Date.now(),
    main: {
      model: undefined,
      isWorking: false,
      stepCount: 0,
      turnStartedAt: undefined,
      turnEndedAt: undefined,
      prompt: '',
      plan: undefined,
      promptCostStart: 0,
      promptBudget: undefined,
      budgetStage: 0,
      costUsd: 0,
      spendByModel: {},
      ctxPercent: undefined,
      ctxTokens: undefined,
      ctxWindow: undefined,
      usage: undefined,
    },
    agents: [],
    activity: [],
    changes: [],
    notices: [],
    steer: [],
    wasteState: newWasteState(),
    promptStats: {
      wasteCount: 0,
      wasteTokens: 0,
      guarded: 0,
      size: undefined,
    },
    reflection: {},
    largeSent: false,
    lastCtxPct: 0,
    lastUserInput: '',
    lastProcessedStepCount: 0,
  };
}

const sanitizeId = (id) => String(id ?? 'session').replace(/[^a-zA-Z0-9._-]/g, '_');

export function stateFilePath(dataDir, conversationId) {
  return join(dataDir, 'state', `${sanitizeId(conversationId)}.json`);
}

export function readConversationState(dataDir, conversationId) {
  const path = stateFilePath(dataDir, conversationId);
  const raw = readJsonSafe(path, null);
  const base = newConversationState(conversationId);
  if (!raw || typeof raw !== 'object') return base;
  return {
    ...base,
    ...raw,
    main: { ...base.main, ...(raw.main ?? {}) },
    wasteState: { ...base.wasteState, ...(raw.wasteState ?? {}) },
    promptStats: { ...base.promptStats, ...(raw.promptStats ?? {}) },
    reflection: { ...base.reflection, ...(raw.reflection ?? {}) },
    agents: Array.isArray(raw.agents) ? raw.agents : [],
    activity: Array.isArray(raw.activity) ? raw.activity : [],
    changes: Array.isArray(raw.changes) ? raw.changes : [],
    notices: Array.isArray(raw.notices) ? raw.notices : [],
    steer: Array.isArray(raw.steer) ? raw.steer : [],
  };
}

export function writeConversationState(dataDir, conversationId, state) {
  state.updatedAt = Date.now();
  writeJsonAtomic(stateFilePath(dataDir, conversationId), state);
  return state;
}

export function dayStamp(t = Date.now()) {
  const d = new Date(t);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export function appendLogEntry(dataDir, entry) {
  const file = join(dataDir, 'logs', `${dayStamp(entry.at)}.json`);
  const list = readJsonSafe(file, []);
  const next = [...(Array.isArray(list) ? list : []), entry].slice(-LOG_ENTRIES_KEPT);
  writeJsonAtomic(file, next);
}

export function readLogDay(dataDir, t = Date.now()) {
  const file = join(dataDir, 'logs', `${dayStamp(t)}.json`);
  const list = readJsonSafe(file, []);
  return Array.isArray(list) ? list : [];
}

export function readLogDays(dataDir, days = 7) {
  const out = [];
  for (let d = days - 1; d >= 0; d--) {
    out.push(...readLogDay(dataDir, Date.now() - d * 24 * 3600 * 1000));
  }
  return out.sort((a, b) => a.at - b.at);
}

export function pruneLogs(dataDir) {
  const dir = join(dataDir, 'logs');
  if (!existsSync(dir)) return;
  const oldest = `${dayStamp(Date.now() - LOG_DAYS_KEPT * 24 * 3600 * 1000)}.json`;
  for (const name of readdirSync(dir)) {
    if (name.endsWith('.json') && name < oldest) {
      try {
        rmSync(join(dir, name), { force: true });
      } catch {
        // Ignore cleanup failure.
      }
    }
  }
}

export function addNotice(state, kind, agent, text) {
  const seq = (state._noticeSeq ?? 0) + 1;
  state._noticeSeq = seq;
  const notice = {
    id: `${Date.now()}-${seq}`,
    kind,
    agent,
    text: String(text ?? '').slice(0, 240),
    at: Date.now(),
  };
  state.notices = [...(state.notices ?? []), notice].slice(-NOTICES_KEPT);
  return notice;
}
