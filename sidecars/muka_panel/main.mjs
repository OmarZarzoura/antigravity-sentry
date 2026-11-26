/**
 * SENTRY Overwatch Aux Pane Sidecar Backend.
 * Aggregates hook telemetry, root/subagent transcripts, tool execution matrix,
 * SENTRY Score, extension ecosystem status, and native swarm state into a unified snapshot.
 */

import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';
import {
  readConfig,
  readConversationState,
  readJsonSafe,
  readLogDay,
  readLogDays,
  resolveDataDir,
  writeConfig,
  writeConversationState,
  writeJsonAtomic,
} from '../../lib/store.mjs';
import {
  addUsage,
  cacheRate,
  editDiff,
  estimateUsd,
  modelFamily,
  parseTranscript,
  planProgress,
  stepLabel,
  totalTokens,
  transcriptPathFor,
} from '../../lib/metrics.mjs';
import {
  ANTIGRAVITY_MODELS,
  efficiencyReport,
  recapText,
  routeTaskToModel,
  shortModel,
  sizingStats,
  STUCK_MS,
} from '../../lib/rules.mjs';
import {
  clearSemanticCache,
  readSemanticCache,
  seedSemanticCacheFromHistory,
} from '../../lib/cache.mjs';
import { baseName, clean, clip } from '../../lib/shell.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ID_RE = /^[0-9a-zA-Z_-]{4,}$/;

const STATIC = {
  '/styles.css': ['styles.css', 'text/css'],
  '/app.js': ['app.js', 'application/javascript'],
};

function findAppDataDir() {
  const execData = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
  if (execData) {
    for (let d = execData; d !== dirname(d); d = dirname(d)) {
      if (basename(d) === 'sidecar_data') {
        const appData = dirname(d);
        if (existsSync(join(appData, 'brain'))) return appData;
      }
    }
  }
  const candidates = [
    join(homedir(), '.gemini', 'antigravity'),
    join(homedir(), '.gemini', 'antigravity-ide'),
    join(homedir(), '.gemini', 'antigravity-cli'),
  ];
  return candidates.find((p) => existsSync(join(p, 'brain'))) ?? candidates[0];
}

function readTailLines(filePath, maxBytes = 1_572_864) {
  if (!filePath || !existsSync(filePath)) return [];
  try {
    const size = statSync(filePath).size;
    if (size <= maxBytes) {
      return readFileSync(filePath, 'utf-8').split('\n').filter((l) => l.trim());
    }
    const fd = openSync(filePath, 'r');
    try {
      const buf = Buffer.allocUnsafe(maxBytes);
      readSync(fd, buf, 0, maxBytes, size - maxBytes);
      const text = buf.toString('utf-8');
      const nl = text.indexOf('\n');
      return (nl >= 0 ? text.slice(nl + 1) : text).split('\n').filter((l) => l.trim());
    } finally {
      closeSync(fd);
    }
  } catch {
    return [];
  }
}

function collectKnownSubagents(appData, dataDir) {
  const parentsFile = join(dataDir, 'parents.json');
  const parents = readJsonSafe(parentsFile, {});
  let dirty = false;
  const stateDir = join(dataDir, 'state');
  const states = new Map();
  if (existsSync(stateDir)) {
    for (const f of readdirSync(stateDir)) {
      if (!f.endsWith('.json')) continue;
      const id = f.slice(0, -5);
      if (!ID_RE.test(id)) continue;
      const st = readJsonSafe(join(stateDir, f), null);
      if (!st) continue;
      states.set(id, st);
      for (const a of st.agents ?? []) {
        if (!a?.id || a.id === id) continue;
        const childSt = states.get(a.id);
        if (childSt?.main?.prompt) continue; // Never classify a root user chat with its own prompt as a subagent.
        if (!parents[a.id]) {
          parents[a.id] = {
            parentId: id,
            type: a.type || 'subagent',
            model: a.rawModel || a.model || 'inherit',
            startedAt: a.startedAt || Date.now(),
          };
          dirty = true;
        }
      }
    }
  }
  if (dirty) {
    try {
      writeJsonAtomic(parentsFile, parents);
    } catch {
      // Ignore write race.
    }
  }
  return { parents, states };
}

function resolveRootFromParents(parents, convId) {
  let cur = convId;
  const seen = new Set();
  while (cur && parents[cur]?.parentId && !seen.has(cur)) {
    seen.add(cur);
    cur = parents[cur].parentId;
  }
  return cur;
}

function resolveActiveRootConvId(appData, dataDir, explicitConv, fallbackConv = '') {
  const { parents, states } = collectKnownSubagents(appData, dataDir);
  if (explicitConv && ID_RE.test(explicitConv)) {
    return resolveRootFromParents(parents, explicitConv);
  }

  let bestWorkingId = '';
  let bestWorkingMtime = 0;
  let bestId = '';
  let bestMtime = 0;
  const now = Date.now();

  const consider = (id, mtime, st) => {
    if (!id || !ID_RE.test(id) || parents[id]) return;
    if (st?.main?.isWorking && now - mtime < 10 * 60_000 && mtime > bestWorkingMtime) {
      bestWorkingMtime = mtime;
      bestWorkingId = id;
    }
    if (mtime > bestMtime) {
      bestMtime = mtime;
      bestId = id;
    }
  };

  const stateDir = join(dataDir, 'state');
  if (existsSync(stateDir)) {
    for (const f of readdirSync(stateDir)) {
      if (!f.endsWith('.json')) continue;
      const rawId = f.slice(0, -5);
      try {
        consider(rawId, statSync(join(stateDir, f)).mtimeMs, states.get(rawId));
      } catch {
        // Ignore stat error.
      }
    }
  }

  const brainDir = join(appData, 'brain');
  if (existsSync(brainDir)) {
    for (const entry of readdirSync(brainDir)) {
      if (!ID_RE.test(entry) || parents[entry]) continue;
      const tx = join(brainDir, entry, '.system_generated', 'logs', 'transcript.jsonl');
      if (!existsSync(tx)) continue;
      try {
        consider(entry, statSync(tx).mtimeMs, states.get(entry));
      } catch {
        // Ignore stat error.
      }
    }
  }

  return bestWorkingId || bestId || (fallbackConv && ID_RE.test(fallbackConv) ? resolveRootFromParents(parents, fallbackConv) : '');
}

function extractSpawnMeta(transcriptPath) {
  const meta = {};
  if (!transcriptPath || !existsSync(transcriptPath)) return meta;
  const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
  const MODEL_HINT_RE = /\b(gemini-4-neon-(?:xhigh|high|medium|low)|gemini-pro-orchestrator-neon|gemini-4-hydrogen-(?:xhigh|high|medium|low)|claude-(?:opus|sonnet)-5-5-(?:high|medium|low)|gemini-4-argon-(?:high|medium|low)|gemini-3\.8-flash-(?:high|medium|low)|gemini-pro-orchestrator-g1-pro|gpt-oss-120b-medium)\b/i;
  const unq = (v) => (typeof v === 'string' ? v.replace(/^"|"$/g, '') : String(v ?? ''));
  const detectProfile = (promptText, fallback) => {
    const t = String(promptText ?? '');
    const tagged = t.match(/(?:SENTRY Assigned Model Profile:\s*|\[SENTRY Model:\s*)([^\s\]]+)/i);
    if (tagged?.[1]) return tagged[1];
    const inline = t.match(MODEL_HINT_RE);
    if (inline?.[1]) return inline[1];
    return fallback;
  };
  try {
    const lines = readTailLines(transcriptPath);
    let pendingInvokes = [];
    const swarmNameToId = {};
    for (const l of lines) {
      let s;
      try {
        s = JSON.parse(l);
      } catch {
        continue;
      }
      if (!s || typeof s !== 'object') continue;
      if (s.type === 'PLANNER_RESPONSE' && Array.isArray(s.tool_calls)) {
        pendingInvokes = s.tool_calls.filter((tc) => tc.name === 'invoke_subagent');
        const ts = s.created_at ? Date.parse(s.created_at) : undefined;
        for (const tc of s.tool_calls) {
          if (tc.name === 'send_message' && tc.args?.Recipient) {
            const rid = unq(tc.args.Recipient);
            if (meta[rid]) meta[rid].canceled = false;
          } else if (tc.name === 'swarm') {
            const sa = tc.args ?? {};
            const act = unq(sa.action).toLowerCase();
            const wName = unq(sa.name);
            if (act === 'add' && wName) {
              const sid = swarmNameToId[wName] || `swarm-${wName}`;
              swarmNameToId[wName] = sid;
              meta[sid] = {
                type: wName,
                role: clean(unq(sa.brief || wName)).slice(0, 60) || `${wName} (swarm)`,
                model: detectProfile(sa.brief, unq(sa.model) || 'inherit'),
                prompt: clip(clean(unq(sa.brief) || ''), 160),
                startedAt: ts,
                canceled: false,
              };
            } else if (act === 'model' && wName && sa.model) {
              const sid = swarmNameToId[wName] || `swarm-${wName}`;
              if (meta[sid]) meta[sid].model = unq(sa.model);
            } else if (act === 'kill' && wName) {
              const sid = swarmNameToId[wName] || `swarm-${wName}`;
              if (meta[sid]) meta[sid].canceled = true;
            }
          }
        }
      } else if (s.type === 'GENERIC') {
        const text = String(s.content ?? '');
        if (text.includes('Created the following subagent')) {
          const ids = [...new Set(text.match(UUID_RE) ?? [])];
          for (const id of ids) {
            const tc = pendingInvokes.shift();
            const a = tc?.args ?? {};
            const rawPrompt = unq(a.Prompt) || '';
            meta[id] = {
              type: unq(a.TypeName) || 'subagent',
              role: unq(a.Role) || '',
              model: detectProfile(`${rawPrompt} ${unq(a.Role)}`, unq(a.Model) || 'inherit'),
              prompt: clip(clean(rawPrompt), 160),
              startedAt: s.created_at ? Date.parse(s.created_at) : undefined,
              canceled: false,
            };
          }
        }
      } else if (s.type === 'USER_INPUT' || s.type === 'SYSTEM_MESSAGE') {
        const text = String(s.content ?? '');
        if (text.includes('explicitly canceled')) {
          for (const id of text.match(UUID_RE) ?? []) {
            meta[id] = { ...(meta[id] || { type: 'subagent', role: '', model: 'inherit' }), canceled: true };
          }
        }
      }
    }
  } catch {
    // Best-effort enrichment.
  }
  return meta;
}

function extractTranscriptSteps(transcriptPath, limit = 30) {
  const steps = [];
  const fileChanges = new Map();
  if (!transcriptPath || !existsSync(transcriptPath)) return { steps, fileChanges: [] };
  const editTools = new Set(['edit_file', 'write_file', 'replace_file_content', 'multi_replace_file_content', 'write_to_file', 'Edit', 'Write']);
  try {
    const lines = readTailLines(transcriptPath);
    for (const l of lines) {
      let s;
      try {
        s = JSON.parse(l);
      } catch {
        continue;
      }
      if (s?.type !== 'PLANNER_RESPONSE' || !Array.isArray(s.tool_calls)) continue;
      const at = s.created_at ? Date.parse(s.created_at) : Date.now();
      for (const tc of s.tool_calls) {
        const tool = tc.name || 'step';
        const args = tc.args ?? {};
        const label = stepLabel(tool, args);
        steps.push({ id: `${at}-${steps.length}`, tool, label, at });
        if (editTools.has(tool)) {
          const path = clean(args.Path || args.AbsolutePath || args.TargetFile || args.file_path || '');
          if (path) {
            const made = editDiff(tool, args);
            const prev = fileChanges.get(path) || { path, count: 0, at, edits: [] };
            prev.count += 1;
            prev.at = Math.max(prev.at, at);
            if (made) prev.edits.push({ at, tool, diff: made.diff, isCut: made.isCut || undefined });
            prev.edits = prev.edits.slice(-3);
            fileChanges.set(path, prev);
          }
        }
      }
    }
  } catch {
    // Best-effort transcript step scan.
  }
  return { steps: steps.slice(-limit), fileChanges: Array.from(fileChanges.values()) };
}

function lastUserPromptFromTail(txPath) {
  const lines = readTailLines(txPath, 262_144);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const s = JSON.parse(lines[i]);
      if (s?.type === 'USER_INPUT' && s?.source === 'USER_EXPLICIT' && s?.content) {
        let text = String(s.content);
        const ur = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
        if (ur?.[1]) text = ur[1];
        else text = text.replace(/<ADDITIONAL_METADATA>[\s\S]*$/i, '');
        return clip(clean(text), 90);
      }
    } catch {
      // Ignore malformed line.
    }
  }
  return '';
}

function listRecentRootConversations(appData, dataDir) {
  const { parents, states } = collectKnownSubagents(appData, dataDir);
  const map = new Map();
  const brainDir = join(appData, 'brain');
  if (existsSync(brainDir)) {
    for (const entry of readdirSync(brainDir)) {
      if (!ID_RE.test(entry) || parents[entry]) continue;
      const tx = join(brainDir, entry, '.system_generated', 'logs', 'transcript.jsonl');
      if (!existsSync(tx)) continue;
      try {
        map.set(entry, { id: entry, updatedAt: statSync(tx).mtimeMs, tx });
      } catch {
        // Ignore stat error.
      }
    }
  }
  const stateDir = join(dataDir, 'state');
  if (existsSync(stateDir)) {
    for (const f of readdirSync(stateDir)) {
      if (!f.endsWith('.json')) continue;
      const id = f.slice(0, -5);
      if (!ID_RE.test(id) || parents[id]) continue;
      try {
        const m = statSync(join(stateDir, f)).mtimeMs;
        const prev = map.get(id);
        if (!prev || m > prev.updatedAt) map.set(id, { id, updatedAt: m, tx: prev?.tx });
      } catch {
        // Ignore stat error.
      }
    }
  }
  return Array.from(map.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 8)
    .map((item) => {
      const st = states.get(item.id) || readConversationState(dataDir, item.id);
      const title = clean(st.main?.prompt || '') || (item.tx ? lastUserPromptFromTail(item.tx) : '') || item.id.slice(0, 8);
      return {
        id: item.id,
        updatedAt: item.updatedAt,
        title: clip(title, 64),
        model: st.main?.model || '',
        ctxTokens: st.main?.ctxTokens ?? 0,
        ctxPercent: st.main?.ctxPercent ?? 0,
        stepCount: st.main?.stepCount ?? 0,
        isWorking: Boolean(st.main?.isWorking && Date.now() - item.updatedAt < 10 * 60_000),
        costUsd: st.main?.costUsd ?? 0,
      };
    });
}

function computeSentryScore(mainInfo, agents, allUsage, stuck, notices) {
  const cacheScore = cacheRate(allUsage) ?? 80;
  const failedAgents = agents.filter((a) => a.status === 'failed').length;
  const errorNotices = (notices || []).filter((n) => n.kind === 'error' || n.kind === 'failed').length;
  const reliabilityScore = Math.max(0, Math.min(100, 100 - failedAgents * 15 - errorNotices * 5 - stuck.length * 20));
  const optimalHelpers = agents.filter((a) => ['flash', 'flash_lite', 'haiku', 'neon', 'neon-xh', 'neon-low', 'neon-orch'].includes(shortModel(a.model))).length;
  const modelDisciplineScore = agents.length > 0 ? Math.round((optimalHelpers / agents.length) * 100) : 100;
  const ctxPct = Number(mainInfo?.ctxPercent ?? 0);
  const headroomScore = Math.max(0, Math.min(100, Math.round(100 - Math.max(0, ctxPct - 35) * 1.4)));
  const overall = Math.round(cacheScore * 0.3 + reliabilityScore * 0.3 + modelDisciplineScore * 0.2 + headroomScore * 0.2);
  const grade = overall >= 95 ? 'S+' : overall >= 88 ? 'S' : overall >= 78 ? 'A' : overall >= 65 ? 'B' : 'C';
  return {
    overall,
    grade,
    pillars: { cacheScore, reliabilityScore, modelDisciplineScore, headroomScore },
  };
}

function computeToolMatrix(activity) {
  const byTool = new Map();
  for (const s of activity || []) {
    const tool = clean(s.tool || 'step');
    const rec = byTool.get(tool) || { tool, count: 0, errors: 0, agents: new Set() };
    rec.count += 1;
    if (s.outcome) rec.errors += 1;
    if (s.agent) rec.agents.add(s.agent);
    byTool.set(tool, rec);
  }
  return Array.from(byTool.values())
    .map((r) => ({ tool: r.tool, count: r.count, errors: r.errors, agents: Array.from(r.agents) }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);
}

function gatherEcosystemStatus(appData) {
  const defs = [
    { id: 'muka', name: 'SENTRY', log: join(appData, 'sidecar_data', 'muka', 'muka_panel', 'logs', 'sidecar.log'), link: 'sidecar://muka/muka_panel/' },
    { id: 'social-hub', name: 'Social Hub', log: join(appData, 'sidecar_data', 'social-hub', 'social_panel', 'logs', 'sidecar.log'), link: 'sidecar://social-hub/social_panel/' },
    { id: 'rea', name: 'REA', log: join(appData, 'sidecar_data', 'rea', 'rea_panel', 'logs', 'sidecar.log'), link: 'sidecar://rea/rea_panel/' },
    { id: 'figma', name: 'Figma Studio', log: join(appData, 'sidecar_data', 'figma', 'figma_panel', 'logs', 'sidecar.log'), link: 'sidecar://figma/figma_panel/' },
  ];
  const accounts = readJsonSafe(join(appData, 'plugin_data', 'social-hub', 'accounts.json'), []);
  return defs.map((d) => {
    let endpoint = '';
    if (existsSync(d.log)) {
      try {
        const lines = readFileSync(d.log, 'utf-8').split('\n').slice(-15);
        for (let i = lines.length - 1; i >= 0; i--) {
          const m = lines[i].match(/listening on (127\.0\.0\.1:\d+)/);
          if (m) {
            endpoint = m[1];
            break;
          }
        }
      } catch {
        // Ignore read error.
      }
    }
    const detail =
      d.id === 'social-hub' && Array.isArray(accounts)
        ? `${accounts.length} accounts (${accounts.filter((a) => a.status === 'connected').length} synced)`
        : d.id === 'rea'
          ? '207 reverse-engineering tools'
          : d.id === 'figma'
            ? '16 skills · 43 MCP tools'
            : 'God-Tier Agent Overwatch';
    return { ...d, status: endpoint ? 'online' : 'standby', endpoint, detail };
  });
}

function computeUiVersion() {
  try {
    const a = statSync(join(__dirname, 'app.js')).mtimeMs;
    const s = statSync(join(__dirname, 'styles.css')).mtimeMs;
    return `${Math.round(a)}-${Math.round(s)}`;
  } catch {
    return '0';
  }
}

function summarizeAgentTelemetry(steps, fileChanges, startedAt, endedAt) {
  const counts = new Map();
  const files = new Set((fileChanges || []).map((c) => baseName(c.path)).filter(Boolean));
  for (const s of steps || []) {
    const tool = clean(s.tool || 'step');
    counts.set(tool, (counts.get(tool) || 0) + 1);
    const m = String(s.label || '').match(/^(?:Edit|Write)\s+(.+)$/);
    if (m) files.add(m[1]);
  }
  const toolMix = Array.from(counts.entries())
    .map(([tool, count]) => ({ tool, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  const N = 12;
  const sparkBins = new Array(N).fill(0);
  const t0 = startedAt || (steps?.[0]?.at ?? Date.now() - 60_000);
  const t1 = Math.max(t0 + 1, endedAt || Date.now());
  for (const s of steps || []) {
    const t = Number.isFinite(s.at) ? s.at : t1;
    const idx = Math.min(N - 1, Math.max(0, Math.floor(((t - t0) / (t1 - t0)) * N)));
    sparkBins[idx] += 1;
  }
  return { toolMix, filesTouched: Array.from(files).slice(0, 8), sparkBins };
}

function deriveAgentDoing(steps, filesTouched, status, type) {
  const list = Array.isArray(steps) ? steps : [];
  let picked = null;
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]?.tool && list[i].tool !== 'send_message') {
      picked = list[i];
      break;
    }
  }
  if (!picked && list.length > 0) picked = list[list.length - 1];
  let raw = clean(picked?.label || picked?.tool || '');
  raw = raw.replace(/^Cmd:\s*/i, '');
  if (raw === 'webview_browser') {
    const bwCount = list.filter((s) => s.tool === 'webview_browser').length;
    raw = `Browser automation (${bwCount} ops)`;
  } else if (raw === 'send_message') {
    raw = 'Reported findings to Main';
  }
  if (!raw) {
    raw = status === 'running' ? `Running ${type || 'agent'} tasks` : `Completed ${type || 'agent'} mission`;
  }
  if (filesTouched?.length > 0 && !raw.toLowerCase().includes(filesTouched[0].toLowerCase())) {
    return clip(`${raw} · ${filesTouched[0]}${filesTouched.length > 1 ? ` +${filesTouched.length - 1}` : ''}`, 48);
  }
  return clip(raw, 48);
}

function computeCacheSavingsUsd(mainUsage, mainModel, agents) {
  const savedFor = (u, m) => {
    const cr = u?.cacheRead ?? 0;
    if (cr <= 0) return 0;
    const full = estimateUsd({ input: cr, output: 0, cacheRead: 0 }, m);
    const cached = estimateUsd({ input: 0, output: 0, cacheRead: cr }, m);
    return Math.max(0, full - cached);
  };
  let total = savedFor(mainUsage, mainModel);
  for (const a of agents || []) {
    total += savedFor(a.usage, a.rawModel || a.model);
  }
  return total;
}

function resolveConvMeta(app, convId) {
  try {
    return app.getConversationMetadata(convId);
  } catch {
    return null;
  }
}

function buildReflectionReview(snap) {
  const m = snap.main ?? {};
  const agents = snap.agents ?? [];
  const files = snap.changes ?? [];
  const notes = snap.notices ?? [];
  const rate = cacheRate(m.usage);
  const lines = [];

  const well = [];
  if (rate !== undefined && rate >= 70) well.push(`Strong prompt-cache reuse (${rate}%) kept input cost low.`);
  if (agents.length > 0 && agents.every((a) => a.status === 'done')) {
    well.push(`All ${agents.length} helper${agents.length === 1 ? '' : 's'} completed without failure.`);
  }
  if (files.length > 0 && notes.filter((n) => n.kind === 'error' || n.kind === 'failed').length === 0) {
    well.push(`Edited ${files.length} file${files.length === 1 ? '' : 's'} cleanly with no tool failures.`);
  }
  if (well.length === 0) well.push(`Completed ${m.stepCount ?? 0} Main step${(m.stepCount ?? 0) === 1 ? '' : 's'}.`);

  const risky = [];
  const waste = notes.filter((n) => n.kind === 'waste');
  const errors = notes.filter((n) => n.kind === 'error' || n.kind === 'failed');
  const outside = notes.filter((n) => n.kind === 'outside');
  const riskyCmds = notes.filter((n) => n.kind === 'risky');
  if (waste.length > 0) risky.push(`${waste.length} waste event${waste.length === 1 ? '' : 's'} caught (${waste.slice(-2).map((w) => w.text).join('; ')}).`);
  if (errors.length > 0) risky.push(`${errors.length} failed step${errors.length === 1 ? '' : 's'} encountered.`);
  if (outside.length > 0) risky.push(`${outside.length} edit${outside.length === 1 ? '' : 's'} touched paths outside the active workspace.`);
  if (riskyCmds.length > 0) risky.push(`${riskyCmds.length} risky command${riskyCmds.length === 1 ? '' : 's'} run.`);
  if (risky.length === 0) risky.push('No waste loops, outside writes, or tool failures recorded.');

  const next = [];
  if (rate !== undefined && rate < 50 && totalTokens(m.usage) > 15000) {
    next.push('Keep a focused topic per chat to raise prompt-cache hits above 50%.');
  }
  if ((m.ctxPercent ?? 0) >= 70) {
    next.push('Context is filling up; delegate large file reads to an Explore (flash_lite) helper or start a fresh turn.');
  }
  if (agents.length === 0 && (m.stepCount ?? 0) > 25) {
    next.push('Task crossed 25 solo steps; consider splitting discovery/pieces across Explore & builder helpers earlier.');
  }
  if (next.length === 0) next.push('Task sizing and delegation look balanced.');

  lines.push('### Went well', ...well.map((x) => `- ${x}`), '', '### Wasteful or risky', ...risky.map((x) => `- ${x}`), '', '### Do differently next time', ...next.map((x) => `- ${x}`));
  return lines.join('\n');
}

function gatherSnapshot(appData, dataDir, convId) {
  const cfg = readConfig(dataDir);
  const state = readConversationState(dataDir, convId);
  const parents = readJsonSafe(join(dataDir, 'parents.json'), {});
  const rootTx = parseTranscript(transcriptPathFor(appData, convId), state.main.model || 'pro');

  const mainModel = state.main.model || 'pro';
  const mainUsage = rootTx?.usage ?? state.main.usage;
  const mainInfo = {
    ...state.main,
    model: mainModel,
    usage: mainUsage,
    ctxTokens: rootTx?.ctxTokens ?? state.main.ctxTokens,
    ctxWindow: rootTx?.ctxWindow ?? state.main.ctxWindow,
    ctxPercent: rootTx?.ctxPercent ?? state.main.ctxPercent,
    isWorking: rootTx ? rootTx.isWorking : state.main.isWorking,
    stepCount: rootTx ? Math.max(state.main.stepCount ?? 0, rootTx.stepCount) : state.main.stepCount,
    turnStartedAt: state.main.turnStartedAt ?? rootTx?.turnStartedAt,
    turnEndedAt: rootTx?.isWorking ? undefined : (state.main.turnEndedAt ?? rootTx?.turnEndedAt),
    current: state.main.current ?? (rootTx?.lastActivity ? { tool: 'step', label: rootTx.lastActivity, at: Date.now() } : undefined),
  };

  // Discover all child subagents + native swarm members under this conversation.
  const spawnMeta = extractSpawnMeta(transcriptPathFor(appData, convId));
  const agentMap = new Map();
  for (const a of state.agents ?? []) {
    const sm = spawnMeta[a.id];
    agentMap.set(a.id, {
      ...a,
      type: a.type && a.type !== 'subagent' ? a.type : sm?.type || a.type || 'subagent',
      description: a.description || sm?.role || '',
      startedAt: a.startedAt || sm?.startedAt || Date.now(),
    });
  }
  for (const [childId, meta] of Object.entries(parents)) {
    if (meta.parentId === convId || agentMap.has(meta.parentId)) {
      if (!agentMap.has(childId)) {
        const sm = spawnMeta[childId];
        agentMap.set(childId, {
          id: childId,
          parentId: meta.parentId === convId ? undefined : meta.parentId,
          type: meta.type && meta.type !== 'subagent' ? meta.type : sm?.type || meta.type || 'subagent',
          description: meta.description || sm?.role || '',
          model: shortModel(meta.model || sm?.model || 'inherit'),
          status: 'running',
          startedAt: meta.startedAt || sm?.startedAt || Date.now(),
          steps: [],
          stepCount: 0,
        });
      }
    }
  }
  for (const childId of [...new Set([...(rootTx?.spawnedIds ?? []), ...Object.keys(spawnMeta)])]) {
    if (!agentMap.has(childId)) {
      const sm = spawnMeta[childId];
      agentMap.set(childId, {
        id: childId,
        parentId: undefined,
        type: sm?.type || 'subagent',
        description: sm?.role || '',
        model: shortModel(sm?.model || 'inherit'),
        status: sm?.canceled ? 'stopped' : 'running',
        startedAt: sm?.startedAt || Date.now(),
        steps: [],
        stepCount: 0,
      });
    } else if (spawnMeta[childId]?.canceled) {
      agentMap.get(childId).status = 'stopped';
    }
  }

  // Also include native swarm workers if a swarm lives under this conversation.
  const swarmMembersFile = join(appData, 'brain', convId, '.system_generated', 'swarm', 'members.json');
  const swarmRoster = readJsonSafe(swarmMembersFile, null);
  if (swarmRoster?.members && typeof swarmRoster.members === 'object') {
    for (const [name, m] of Object.entries(swarmRoster.members)) {
      if (!m || m.role === 'coordinator') continue;
      const id = m.conversation_id || `swarm-${name}`;
      const aliasKey = `swarm-${name}`;
      const alias = aliasKey !== id ? agentMap.get(aliasKey) : undefined;
      if (alias) {
        agentMap.delete(aliasKey);
        if (!spawnMeta[id] && spawnMeta[aliasKey]) spawnMeta[id] = spawnMeta[aliasKey];
      }
      if (!agentMap.has(id)) {
        agentMap.set(id, {
          ...(alias || {}),
          id,
          parentId: undefined,
          type: name,
          description: alias?.description || (m.role && m.role !== 'worker' ? `${m.role} (swarm)` : 'swarm worker'),
          model: shortModel(m.model || alias?.model || mainModel),
          rawModel: m.model || alias?.model || mainModel,
          status: m.killed ? 'stopped' : 'running',
          startedAt: alias?.startedAt || Date.now(),
          steps: [],
          stepCount: 0,
        });
      }
    }
  }

  // Enrich each agent from its own transcript + child state file.
  const rootDetails = extractTranscriptSteps(transcriptPathFor(appData, convId), 40);
  const mergedChanges = [...(state.changes ?? [])];
  for (const rc of rootDetails.fileChanges) {
    if (!mergedChanges.some((x) => x.path === rc.path)) {
      mergedChanges.push({ ...rc, agents: ['Main'], edits: rc.edits.map((e) => ({ ...e, agent: 'Main' })) });
    }
  }
  const mergedNotices = [...(state.notices ?? [])];
  const mergedActivity = [...(state.activity ?? [])];
  if (mergedActivity.length === 0 && rootDetails.steps.length > 0) {
    for (const s of rootDetails.steps) mergedActivity.push({ ...s, agent: 'Main' });
  }
  const spendByModel = {};
  const addSpend = (m, u) => {
    const usd = estimateUsd(u, m);
    if (usd <= 0) return;
    const fam = modelFamily(m);
    spendByModel[fam] = (spendByModel[fam] ?? 0) + usd;
  };
  addSpend(mainModel, mainUsage);

  const agents = [];
  for (const agent of agentMap.values()) {
    const childState = readConversationState(dataDir, agent.id);
    const childTxPath = transcriptPathFor(appData, agent.id);
    const childTx = parseTranscript(childTxPath, agent.model || mainModel);
    const childUsage = childTx?.usage ?? childState.main.usage ?? agent.usage;
    const spawnedModel = spawnMeta[agent.id]?.model;
    const childModel =
      spawnedModel && spawnedModel !== 'inherit'
        ? spawnedModel
        : childState.main.model || agent.rawModel || agent.model || mainModel;
    addSpend(childModel, childUsage);

    const status =
      agent.status === 'stopped'
        ? 'stopped'
        : childTx?.lastStepStatus === 'ERROR'
          ? 'failed'
          : childTx
            ? childTx.isWorking
              ? 'running'
              : 'done'
            : agent.status;

    const childTxDetails = childState.activity?.length > 0 ? null : extractTranscriptSteps(childTxPath, 35);
    const steps =
      childState.activity?.length > 0
        ? childState.activity.map((s) => ({ id: s.id, tool: s.tool, label: s.label, at: s.at, outcome: s.outcome }))
        : childTxDetails?.steps?.length > 0
          ? childTxDetails.steps
          : agent.steps ?? [];

    if (steps.length === 0 && childTx?.lastActivity) {
      steps.push({ tool: 'step', label: childTx.lastActivity, at: childTx.mtimeMs || Date.now() });
    }

    const changeSource = childState.changes?.length > 0 ? childState.changes : childTxDetails?.fileChanges ?? [];
    for (const c of changeSource) {
      const existing = mergedChanges.find((x) => x.path === c.path);
      if (existing) {
        existing.count += c.count;
        existing.at = Math.max(existing.at, c.at);
        for (const who of c.agents ?? [agent.type]) {
          if (!existing.agents.includes(who)) existing.agents.push(who);
        }
      } else {
        mergedChanges.push({
          ...c,
          agents: [agent.type],
          edits: (c.edits || []).map((e) => ({ ...e, agent: e.agent || agent.type })),
        });
      }
    }
    for (const n of childState.notices ?? []) {
      if (!mergedNotices.some((x) => x.id === n.id)) mergedNotices.push({ ...n, agent: agent.type });
    }
    const actSource = childState.activity?.length > 0 ? childState.activity : childTxDetails?.steps ?? [];
    for (const act of actSource) {
      if (!mergedActivity.some((x) => x.id && x.id === act.id && x.agentId === agent.id)) {
        mergedActivity.push({ ...act, agentId: agent.id, agent: agent.type });
      }
    }

    const startedAt = agent.startedAt || childTx?.turnStartedAt || Date.now();
    const endedAt = status === 'running' ? undefined : (agent.endedAt ?? childTx?.turnEndedAt ?? Date.now());
    const agentTel = summarizeAgentTelemetry(steps, changeSource, startedAt, endedAt ?? Date.now());

    agents.push({
      ...agent,
      parentId: agent.parentId === convId ? undefined : agent.parentId,
      model: shortModel(childModel),
      rawModel: childModel,
      status,
      usage: childUsage,
      stepCount: Math.max(agent.stepCount ?? 0, childTx?.stepCount ?? 0, steps.length),
      steps: steps.slice(-25),
      toolMix: agentTel.toolMix,
      filesTouched: agentTel.filesTouched,
      sparkBins: agentTel.sparkBins,
      doing: deriveAgentDoing(steps, agentTel.filesTouched, status, agent.type),
      mission: spawnMeta[agent.id]?.prompt || '',
      startedAt,
      endedAt,
    });
  }

  mergedActivity.sort((a, b) => a.at - b.at);
  mergedNotices.sort((a, b) => a.at - b.at);

  const totalCostUsd = Object.values(spendByModel).reduce((s, v) => s + v, 0);
  mainInfo.costUsd = totalCostUsd;
  mainInfo.spendByModel = spendByModel;

  const now = Date.now();
  const stuck = agents
    .filter((a) => a.status === 'running')
    .map((a) => {
      const lastStep = a.steps[a.steps.length - 1];
      const since = lastStep?.at ?? a.startedAt;
      return { agent: a, step: lastStep ?? { tool: '', label: 'starting', at: since }, ms: now - since };
    })
    .filter((s) => s.ms > STUCK_MS);

  const warnings = [];
  for (const s of stuck) {
    warnings.push(`${s.agent.type} has been on "${s.step.label}" for ${Math.round(s.ms / 60000)}m: may be stuck.`);
  }
  if ((mainInfo.ctxPercent ?? 0) >= 80) {
    warnings.push(`Context is ~${mainInfo.ctxPercent}% full: consider wrapping up or delegating reads.`);
  } else if ((mainInfo.ctxTokens ?? 0) >= 150_000) {
    const ctxK = Math.round((mainInfo.ctxTokens ?? 0) / 1000);
    warnings.push(`High context (~${ctxK}k tok): every solo step re-sends ${ctxK}k tokens. Click '⚡ Optimize Tokens' or run /compact.`);
  }
  const rate = cacheRate(mainUsage);
  const totalIn = (mainUsage?.input ?? 0) + (mainUsage?.cacheRead ?? 0);
  if (rate !== undefined && rate < 50 && totalIn >= 10000) {
    warnings.push(`Only ${rate}% of Main's input came from the prompt cache.`);
  }

  const allUsage = agents.reduce((acc, a) => addUsage(acc, a.usage), mainUsage);
  const sentryScore = computeSentryScore(mainInfo, agents, allUsage, stuck, mergedNotices);
  const toolMatrix = computeToolMatrix(mergedActivity);
  const conversations = listRecentRootConversations(appData, dataDir);
  const ecosystem = gatherEcosystemStatus(appData);
  const totalStepsAllAgents = (mainInfo.stepCount ?? 0) + agents.reduce((sum, a) => sum + (a.stepCount ?? 0), 0);
  const elapsedMins = Math.max(0.25, ((mainInfo.isWorking ? now : mainInfo.turnEndedAt ?? now) - (mainInfo.turnStartedAt ?? now)) / 60_000);
  const mem = readSemanticCache(dataDir);
  const semanticCache = {
    entriesCount: mem.entries.length,
    totalHits: mem.stats.totalHits,
    totalSavedTokens: mem.stats.totalSavedTokens,
    totalSavedUsd: estimateUsd({ input: mem.stats.totalSavedTokens, output: 0, cacheRead: 0 }, mainModel),
    entries: [...mem.entries]
      .sort((a, b) => (b.lastHitAt || b.updatedAt || 0) - (a.lastHitAt || a.updatedAt || 0))
      .slice(0, 20)
      .map((e) => ({
        id: e.id,
        prompt: e.prompt,
        answerSummary: e.answerSummary,
        project: e.project,
        files: e.files || [],
        commands: e.commands || [],
        hits: e.hits || 0,
        savedTokens: e.savedTokens || 0,
        updatedAt: e.updatedAt,
        lastHitAt: e.lastHitAt,
      })),
  };

  const cacheSavedUsd = computeCacheSavingsUsd(mainUsage, mainModel, agents);
  const cacheSavedTokens = allUsage?.cacheRead ?? 0;
  const blockedWasteTokens = state.promptStats?.savedTokens ?? 0;
  const offloadSavedTokens =
    agents.reduce((sum, a) => sum + Math.max(0, (mainInfo.ctxTokens || 60_000) - 12_000) * (a.stepCount || 0), 0) +
    blockedWasteTokens +
    semanticCache.totalSavedTokens;
  const offloadSavedUsd = estimateUsd({ input: 0, output: 0, cacheRead: offloadSavedTokens }, mainModel);
  const savings = {
    cacheSavedUsd,
    cacheSavedTokens,
    offloadSavedTokens,
    offloadSavedUsd,
    blockedWasteTokens,
    cacheHits: state.promptStats?.cacheHits ?? 0,
    semanticSavedTokens: semanticCache.totalSavedTokens,
    semanticSavedUsd: semanticCache.totalSavedUsd,
    totalSavedUsd: cacheSavedUsd + offloadSavedUsd + semanticCache.totalSavedUsd,
    totalSavedTokens: cacheSavedTokens + offloadSavedTokens,
    actionsCount: (state.promptStats?.savedActions ?? 0) + (state.promptStats?.guarded ?? 0) + (state.promptStats?.wasteCount ?? 0),
    ctxAlert: (mainInfo.ctxTokens ?? 0) >= 150_000,
  };
  const telemetry = {
    cacheSavedUsd,
    totalStepsAllAgents,
    tokensPerMin: Math.round(totalTokens(allUsage) / elapsedMins),
    stepsPerMin: Number((totalStepsAllAgents / elapsedMins).toFixed(1)),
    activeCount: agents.filter((a) => a.status === 'running').length,
  };
  const uiVersion = computeUiVersion();
  const weekLogs = readLogDays(dataDir, 7);
  const todayLogs = readLogDay(dataDir, now);
  const d = new Date(now);
  const todayLabel = `today (${d.getDate()}/${d.getMonth() + 1})`;

  return {
    conversationId: convId,
    uiVersion,
    config: cfg,
    main: mainInfo,
    agents,
    activity: mergedActivity.slice(-200),
    changes: mergedChanges.slice(-200),
    notices: mergedNotices.slice(-30),
    steer: state.steer ?? [],
    reflection: state.reflection ?? {},
    allUsage,
    sentryScore,
    toolMatrix,
    telemetry,
    savings,
    semanticCache,
    modelCatalog: ANTIGRAVITY_MODELS,
    conversations,
    ecosystem,
    stuck,
    warnings,
    plan: planProgress(mainInfo.plan),
    reportMarkdown: efficiencyReport(weekLogs, 7),
    recapMarkdown: recapText(todayLogs, todayLabel),
    sizing: sizingStats(weekLogs),
    swarmTitle: swarmRoster?.title || null,
    now,
  };
}

const app = new SidecarApp();

app.page('/', () => readFileSync(join(__dirname, 'index.html'), 'utf-8'));

for (const [route, [file, type]] of Object.entries(STATIC)) {
  app.api(route, () => new Response(readFileSync(join(__dirname, file), 'utf-8'), { contentType: type }), 'GET');
}

app.api(
  '/api/muka',
  (data) => {
    const appData = findAppDataDir();
    const dataDir = resolveDataDir({ appData });
    const conv = resolveActiveRootConvId(appData, dataDir, data.conversationId || '', app.config.conversationId || '');
    if (!conv || !ID_RE.test(conv)) {
      return {
        conversationId: conv || null,
        empty: true,
        config: readConfig(dataDir),
        reportMarkdown: efficiencyReport(readLogDays(dataDir, 7), 7),
        recapMarkdown: recapText(readLogDay(dataDir, Date.now()), 'today'),
      };
    }
    const snap = gatherSnapshot(appData, dataDir, conv);
    const sig = JSON.stringify({
      ui: snap.uiVersion,
      cfg: snap.config,
      m: [snap.main.isWorking, snap.main.stepCount, snap.main.ctxTokens, snap.main.costUsd, snap.main.plan],
      a: snap.agents.map((x) => [x.id, x.status, x.stepCount, x.doing, x.steps.at(-1)?.at]),
      n: snap.notices.at(-1)?.id,
      c: snap.changes.length,
      s: snap.steer.map((x) => [x.id, x.deliveredAt]),
      r: snap.reflection?.reviewAt,
      sc: [snap.semanticCache?.entriesCount, snap.semanticCache?.totalHits],
    });
    const etag = Buffer.from(sig).toString('base64url').slice(0, 24);
    if (data.etag && data.etag === etag) {
      return { conversationId: conv, unchanged: true, etag, now: snap.now };
    }
    return { ...snap, etag };
  },
  'GET',
);

app.api('/api/steer', (data) => {
  const appData = findAppDataDir();
  const dataDir = resolveDataDir({ appData });
  const conv = resolveActiveRootConvId(appData, dataDir, data.conversationId || '', app.config.conversationId || '');
  const text = clean(data.text || '');
  if (!conv || !text) return { ok: false, error: 'Missing conversationId or text' };
  const target = data.to || 'main';
  const targetConv = target === 'main' ? conv : target;
  const st = readConversationState(dataDir, targetConv);
  const note = {
    id: `steer-${Date.now()}`,
    text: clip(text, 1000),
    to: 'main',
    toLabel: data.toLabel || (target === 'main' ? 'Main' : 'Helper'),
    at: Date.now(),
  };
  // Also record on root conversation steer list so UI shows delivery status immediately.
  const rootSt = targetConv === conv ? st : readConversationState(dataDir, conv);
  const rootNote = { ...note, to: target };
  rootSt.steer = [...(rootSt.steer ?? []), rootNote].slice(-20);
  writeConversationState(dataDir, conv, rootSt);
  if (targetConv !== conv) {
    st.steer = [...(st.steer ?? []), note].slice(-20);
    writeConversationState(dataDir, targetConv, st);
  }
  if (data.wake && targetConv !== conv) {
    try {
      const meta = resolveConvMeta(app, targetConv);
      const projectId = meta?.response?.conversationMetadata?.metadata?.projectId;
      app.sendMessage(targetConv, text, { projectId });
    } catch {
      // Queued for next invocation either way.
    }
  }
  return { ok: true, note: rootNote };
});

app.api('/api/config', (data) => {
  const appData = findAppDataDir();
  const dataDir = resolveDataDir({ appData });
  const allowed = ['enabled', 'smart', 'guard', 'pings', 'motion', 'nudges', 'models', 'memCache', 'budget'];
  const patch = {};
  for (const k of allowed) {
    if (k in data) patch[k] = data[k];
  }
  const config = writeConfig(dataDir, patch);
  return { ok: true, config };
});

app.api('/api/cache/seed', () => {
  const appData = findAppDataDir();
  const dataDir = resolveDataDir({ appData });
  const res = seedSemanticCacheFromHistory(appData, dataDir);
  return { ok: true, ...res };
});

app.api('/api/cache/clear', () => {
  const appData = findAppDataDir();
  const dataDir = resolveDataDir({ appData });
  clearSemanticCache(dataDir);
  return { ok: true };
});

app.api('/api/notices/clear', (data) => {
  const appData = findAppDataDir();
  const dataDir = resolveDataDir({ appData });
  const conv = resolveActiveRootConvId(appData, dataDir, data.conversationId || '', app.config.conversationId || '');
  if (!conv) return { ok: false };
  const st = readConversationState(dataDir, conv);
  st.notices = [];
  writeConversationState(dataDir, conv, st);
  return { ok: true };
});

app.api('/api/reflect', (data) => {
  const appData = findAppDataDir();
  const dataDir = resolveDataDir({ appData });
  const conv = resolveActiveRootConvId(appData, dataDir, data.conversationId || '', app.config.conversationId || '');
  if (!conv) return { ok: false };
  const snap = gatherSnapshot(appData, dataDir, conv);
  const review = buildReflectionReview(snap);
  const st = readConversationState(dataDir, conv);
  st.reflection = { ...(st.reflection ?? {}), review, reviewAt: Date.now(), isBusy: false };
  writeConversationState(dataDir, conv, st);
  return { ok: true, review };
});

app.api('/api/mission', (data) => {
  const appData = findAppDataDir();
  const dataDir = resolveDataDir({ appData });
  const conv = resolveActiveRootConvId(appData, dataDir, data.conversationId || '', app.config.conversationId || '');
  const prompt = clean(data.prompt || '');
  if (!conv || !prompt) return { ok: false, error: 'Missing conversationId or mission prompt' };
  const role = clean(data.role || 'auto');
  const model = clean(data.model || 'auto');
  const engine = clean(data.engine || 'auto');
  const decision = routeTaskToModel({
    prompt,
    role: role === 'auto' || role === 'custom' ? '' : role,
    type: role === 'auto' || role === 'custom' ? '' : role,
    requestedModel: model,
  });
  const isSpecificSwarmModel = decision.swarmModel && !['flash_lite', 'flash', 'pro'].includes(decision.swarmModel);
  let msg = '';
  if (role === 'custom') {
    msg = `${prompt} [SENTRY Model: ${decision.swarmModel}] [SENTRY Model Router: ${decision.swarmModel} / tier "${decision.subagentModel}" — ${decision.reason}]`;
  } else if (engine === 'swarm' || (decision.explicit && isSpecificSwarmModel)) {
    msg = `Execute this mission using a swarm worker or ${decision.role} agent (Swarm model: "${decision.swarmModel}", subagent fallback Model: "${decision.subagentModel}") [SENTRY Model: ${decision.swarmModel}] — [SENTRY Auto-Router: ${decision.reason}]: ${prompt}`;
  } else {
    msg = `Deploy a ${decision.role} subagent (Model: "${decision.subagentModel}", or swarm "${decision.swarmModel}" for multi-turn collaboration) [SENTRY Model: ${decision.swarmModel}] — [SENTRY Router: ${decision.reason}]: ${prompt}`;
  }
  try {
    const meta = resolveConvMeta(app, conv);
    const projectId = meta?.response?.conversationMetadata?.metadata?.projectId;
    app.sendMessage(conv, msg, projectId ? { projectId } : {});
    return { ok: true, dispatched: true, conversationId: conv, decision, message: msg };
  } catch (err) {
    return { ok: false, error: err.message || 'Mission dispatch failed' };
  }
});

app.run();
