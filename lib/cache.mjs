/**
 * SENTRY Semantic Memory Cache: remembers solved tasks, mapped file fingerprints,
 * verified commands, and concise takeaways across chats so similar future prompts
 * skip redundant file searches and burn far fewer tokens.
 */

import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readJsonSafe, writeJsonAtomic } from './store.mjs';
import { normalizeArgs } from './metrics.mjs';
import { baseName, clean, clip } from './shell.mjs';

const MAX_ENTRIES = 250;
const FILE_EXT_RE = /\b[a-z0-9._-]+\.(?:mjs|cjs|js|jsx|ts|tsx|json|css|html|md|py|sh|ps1|yaml|yml|toml|sql|php)\b/gi;
const DOMAIN_RE = /\b[a-z0-9-]+(?:\.[a-z0-9-]+){1,3}\b/gi;

const STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'have', 'has', 'had', 'are', 'was', 'were',
  'will', 'would', 'could', 'should', 'can', 'may', 'might', 'not', 'but', 'you', 'your', 'our',
  'all', 'any', 'use', 'using', 'used', 'make', 'made', 'just', 'now', 'here', 'there', 'then',
  'when', 'where', 'what', 'which', 'how', 'why', 'who', 'into', 'onto', 'over', 'some', 'more',
  'also', 'like', 'want', 'need', 'please', 'work', 'file', 'files', 'code', 'chat', 'chats',
  'add', 'fix', 'update', 'check', 'show', 'get', 'set', 'see',
  'one', 'two', 'other', 'same', 'much', 'very', 'good', 'best', 'only', 'even', 'back', 'still',
]);

export function cacheFilePath(dataDir) {
  return join(dataDir, 'semantic-cache.json');
}

export function readSemanticCache(dataDir) {
  const raw = readJsonSafe(cacheFilePath(dataDir), null);
  const stats = raw?.stats && typeof raw.stats === 'object' ? raw.stats : {};
  return {
    version: 1,
    stats: {
      totalHits: Number(stats.totalHits) || 0,
      totalSavedTokens: Number(stats.totalSavedTokens) || 0,
      totalWrites: Number(stats.totalWrites) || 0,
    },
    entries: Array.isArray(raw?.entries) ? raw.entries : [],
  };
}

export function writeSemanticCache(dataDir, cache) {
  writeJsonAtomic(cacheFilePath(dataDir), cache);
  return cache;
}

export function clearSemanticCache(dataDir) {
  return writeSemanticCache(dataDir, {
    version: 1,
    stats: { totalHits: 0, totalSavedTokens: 0, totalWrites: 0 },
    entries: [],
  });
}

export function stripPromptNoise(raw) {
  let text = String(raw ?? '');
  const req = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (req?.[1]) text = req[1];
  text = text.replace(/<ADDITIONAL_METADATA>[\s\S]*$/i, '');
  text = text.replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, '');
  return clean(text);
}

export function extractArtifacts(text) {
  const s = String(text ?? '');
  const set = new Set();
  for (const m of s.match(FILE_EXT_RE) ?? []) set.add(m.toLowerCase());
  for (const m of s.match(DOMAIN_RE) ?? []) {
    const low = m.toLowerCase();
    if (!low.startsWith('127.0.0') && !low.startsWith('localhost')) set.add(low);
  }
  return Array.from(set);
}

export function tokenize(raw) {
  const cleaned = stripPromptNoise(raw)
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[a-z]:[\\/][^\s]+/gi, (p) => ` ${baseName(p)} `)
    .toLowerCase();
  const words = cleaned.match(/[a-z0-9][a-z0-9._-]{1,}/g) ?? [];
  const tokens = [];
  for (const w of words) {
    const t = w.replace(/^[._-]+|[._-]+$/g, '');
    if (t.length < 3 || /^\d+$/.test(t) || STOPWORDS.has(t)) continue;
    tokens.push(t);
  }
  return [...new Set(tokens)];
}

export function bigrams(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length - 1; i++) {
    out.push(`${tokens[i]}_${tokens[i + 1]}`);
  }
  return out;
}

function setScore(qList, eList) {
  if (!qList.length || !eList.length) return 0;
  const qSet = new Set(qList);
  const eSet = new Set(eList);
  let inter = 0;
  for (const item of qSet) {
    if (eSet.has(item)) inter++;
  }
  if (inter === 0) return 0;
  const union = qSet.size + eSet.size - inter;
  const jaccard = inter / union;
  const contain = inter / Math.min(qSet.size, eSet.size);
  return jaccard * 0.55 + contain * 0.45;
}

export function scoreSimilarity(queryText, entry, project = '', { minTokens = 2 } = {}) {
  const qTokens = tokenize(queryText);
  if (qTokens.length < minTokens) return 0;
  const eTokens = Array.isArray(entry.tokens) && entry.tokens.length ? entry.tokens : tokenize(`${entry.prompt} ${entry.answerSummary || ''}`);
  if (eTokens.length < 1) return 0;

  const qBi = bigrams(qTokens);
  const eBi = Array.isArray(entry.bigrams) ? entry.bigrams : bigrams(eTokens);
  const qArt = extractArtifacts(queryText);
  const eArt = [...new Set([...(entry.artifacts || []), ...(entry.files || []).map((f) => baseName(f).toLowerCase())])];

  const uniScore = setScore(qTokens, eTokens);
  const biScore = setScore(qBi, eBi);
  const artScore = setScore(qArt, eArt);

  let score = uniScore * 0.55 + biScore * 0.25 + artScore * 0.2;
  if (artScore > 0 && uniScore > 0.1) score += 0.12;
  if (project && entry.project && project === entry.project && uniScore > 0.18) score += 0.08;
  return Math.min(1, Number(score.toFixed(4)));
}

export function distillAnswer(rawAnswer) {
  let text = String(rawAnswer ?? '');
  // Strip fenced blocks longer than 160 chars so only facts/references remain compact.
  text = text.replace(/```[\s\S]*?```/g, (blk) => (blk.length > 160 ? ' [code] ' : clean(blk)));
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  text = text.replace(/<agent-embed[^>]*>[\s\S]*?<\/agent-embed>/gi, '');
  text = text.replace(/[`*_#>-]+/g, ' ');
  return clip(clean(text), 420);
}

function safeMtime(p) {
  try {
    return p && existsSync(p) ? statSync(p).mtimeMs : 0;
  } catch {
    return 0;
  }
}

function buildFingerprints(paths) {
  const out = [];
  const seen = new Set();
  for (const rawPath of paths || []) {
    const p = clean(rawPath);
    if (!p || seen.has(p)) continue;
    seen.add(p);
    out.push({
      path: p,
      name: baseName(p),
      mtimeMs: safeMtime(p),
    });
    if (out.length >= 8) break;
  }
  return out;
}

export function recordTaskToCache(dataDir, payload = {}) {
  const prompt = stripPromptNoise(payload.prompt);
  const qTokens = tokenize(prompt);
  if (prompt.length < 12 || qTokens.length < 2) return null;

  const answerSummary = distillAnswer(payload.answer);
  const filePaths = [...new Set((payload.filePaths || []).filter(Boolean))];
  const commands = [...new Set((payload.commands || []).filter(Boolean))].slice(0, 5);
  if (answerSummary.length < 30 && filePaths.length === 0 && commands.length === 0) return null;

  const cache = readSemanticCache(dataDir);
  const project = clean(payload.project || (payload.cwd ? baseName(payload.cwd) : ''));
  const fileFingerprints = buildFingerprints(filePaths);
  const files = fileFingerprints.map((f) => f.name);
  const indexTokens = [...new Set([...qTokens, ...tokenize(answerSummary).slice(0, 14), ...files.map((f) => f.toLowerCase())])].slice(0, 32);
  const artifacts = [...new Set([...extractArtifacts(prompt), ...files.map((f) => f.toLowerCase())])].slice(0, 12);
  const now = Date.now();

  let bestExisting = null;
  let bestScore = 0;
  for (const entry of cache.entries) {
    if (project && entry.project && project !== entry.project) continue;
    const sc = scoreSimilarity(prompt, entry, project);
    if (sc > bestScore) {
      bestScore = sc;
      bestExisting = entry;
    }
  }

  if (bestExisting && bestScore >= 0.78) {
    bestExisting.prompt = clip(prompt, 180);
    bestExisting.answerSummary = answerSummary || bestExisting.answerSummary;
    bestExisting.tokens = indexTokens;
    bestExisting.bigrams = bigrams(qTokens);
    bestExisting.artifacts = artifacts;
    bestExisting.files = files.length ? files : bestExisting.files;
    bestExisting.fileFingerprints = fileFingerprints.length ? fileFingerprints : bestExisting.fileFingerprints;
    bestExisting.commands = commands.length ? commands : bestExisting.commands;
    bestExisting.agents = (payload.agents || []).slice(0, 6);
    bestExisting.model = payload.model || bestExisting.model || '';
    bestExisting.origTokens = Math.max(bestExisting.origTokens || 0, Number(payload.tokens) || 0);
    bestExisting.updatedAt = now;
    writeSemanticCache(dataDir, cache);
    return bestExisting;
  }

  const entry = {
    id: `sc-${now}-${Math.random().toString(36).slice(2, 6)}`,
    prompt: clip(prompt, 180),
    answerSummary,
    project,
    files,
    fileFingerprints,
    commands,
    agents: (payload.agents || []).slice(0, 6),
    model: payload.model || '',
    tokens: indexTokens,
    bigrams: bigrams(qTokens),
    artifacts,
    origTokens: Number(payload.tokens) || 0,
    hits: 0,
    savedTokens: 0,
    createdAt: now,
    updatedAt: now,
    lastHitAt: undefined,
    conversationId: payload.conversationId || '',
  };

  cache.entries.push(entry);
  cache.stats.totalWrites += 1;

  if (cache.entries.length > MAX_ENTRIES) {
    cache.entries.sort((a, b) => (b.hits * 1_000_000 + (b.lastHitAt || b.updatedAt)) - (a.hits * 1_000_000 + (a.lastHitAt || a.updatedAt)));
    cache.entries = cache.entries.slice(0, MAX_ENTRIES);
  }

  writeSemanticCache(dataDir, cache);
  return entry;
}

function checkFreshness(entry) {
  const fps = entry.fileFingerprints || [];
  return fps.map((f) => {
    const cur = safeMtime(f.path);
    const status = !f.mtimeMs || !cur ? 'unknown' : Math.abs(cur - f.mtimeMs) < 1000 ? 'unchanged' : 'modified';
    return { name: f.name, path: f.path, status };
  });
}

export function lookupSemanticCache(dataDir, { prompt = '', project = '', cwd = '', minScore = 0.32, minTokens = 2, limit = 2, recordHit = true } = {}) {
  const cleanPrompt = stripPromptNoise(prompt);
  const qTokens = tokenize(cleanPrompt);
  if (qTokens.length < minTokens) return [];

  const cache = readSemanticCache(dataDir);
  if (cache.entries.length === 0) return [];
  const proj = clean(project || (cwd ? baseName(cwd) : ''));

  const scored = [];
  for (const entry of cache.entries) {
    const score = scoreSimilarity(cleanPrompt, entry, proj, { minTokens });
    if (score >= minScore) scored.push({ entry, score });
  }
  scored.sort((a, b) => b.score - a.score || (b.entry.hits || 0) - (a.entry.hits || 0));
  const picked = scored.slice(0, limit);
  if (picked.length === 0) return [];

  const now = Date.now();
  const out = picked.map(({ entry, score }) => {
    const freshness = checkFreshness(entry);
    const estSavedTokens = Math.min(30_000, Math.max(1_500, Math.round((entry.origTokens || 8_000) * 0.35)));
    if (recordHit) {
      entry.hits = (entry.hits || 0) + 1;
      entry.lastHitAt = now;
      entry.savedTokens = (entry.savedTokens || 0) + estSavedTokens;
      cache.stats.totalHits += 1;
      cache.stats.totalSavedTokens += estSavedTokens;
    }
    return { entry, score, freshness, estSavedTokens };
  });

  if (recordHit) writeSemanticCache(dataDir, cache);
  return out;
}

export function formatCacheHitInjection(hits) {
  if (!hits || hits.length === 0) return '';
  const blocks = hits.map(({ entry, score, freshness }, i) => {
    const pct = Math.round(score * 100);
    const filesStr = freshness.length
      ? freshness.map((f) => `${f.name} (${f.status})`).join(', ')
      : (entry.files || []).join(', ');
    const cmdsStr = (entry.commands || []).slice(0, 3).join('; ');
    return [
      `Match #${i + 1} (${pct}% match${entry.project ? ` · ${entry.project}` : ''}): "${entry.prompt}"`,
      filesStr ? `- Mapped files: ${filesStr}` : '',
      cmdsStr ? `- Verified commands: ${cmdsStr}` : '',
      entry.answerSummary ? `- Takeaway: ${entry.answerSummary}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  });

  return [
    'SENTRY Semantic Cache HIT — similar completed work found:',
    ...blocks,
    'Directive: Reuse these mapped files, facts, and commands directly instead of re-scouting or re-reading unchanged files. Use StartLine/EndLine if inspecting a modified file. If this completely answers the user\'s request, reply directly with zero extra tool calls.',
  ].join('\n\n');
}

function readTail(filePath, maxBytes = 1_572_864) {
  try {
    const size = statSync(filePath).size;
    if (size <= maxBytes) return readFileSync(filePath, 'utf-8');
    const fd = openSync(filePath, 'r');
    try {
      const buf = Buffer.allocUnsafe(maxBytes);
      readSync(fd, buf, 0, maxBytes, size - maxBytes);
      const text = buf.toString('utf-8');
      const nl = text.indexOf('\n');
      return nl >= 0 ? text.slice(nl + 1) : text;
    } finally {
      closeSync(fd);
    }
  } catch {
    return '';
  }
}

export function seedSemanticCacheFromHistory(appData, dataDir) {
  const parents = readJsonSafe(join(dataDir, 'parents.json'), {});
  const brainDir = join(appData, 'brain');
  let added = 0;
  let scanned = 0;
  if (!existsSync(brainDir)) return { scanned, added, totalEntries: readSemanticCache(dataDir).entries.length };

  for (const convId of readdirSync(brainDir)) {
    const txPath = join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
    if (!existsSync(txPath)) continue;
    const st = readJsonSafe(join(dataDir, 'state', `${convId}.json`), null);
    if (parents[convId] && !st?.main?.prompt) continue;
    scanned += 1;

    const raw = readTail(txPath);
    if (!raw) continue;
    const steps = [];
    for (const l of raw.split('\n')) {
      if (!l.trim()) continue;
      try {
        const obj = JSON.parse(l);
        if (obj && typeof obj === 'object') steps.push(obj);
      } catch {
        // Ignore truncated first/last line.
      }
    }

    let curPrompt = '';
    let curAnswer = '';
    let curTokens = 0;
    const curFiles = new Set();
    const curCmds = new Set();

    const flush = () => {
      if (!curPrompt || (!curAnswer && curFiles.size === 0)) return;
      const beforeCount = readSemanticCache(dataDir).entries.length;
      const rec = recordTaskToCache(dataDir, {
        prompt: curPrompt,
        answer: curAnswer,
        project: st?.cwd ? baseName(st.cwd) : '',
        cwd: st?.cwd || '',
        filePaths: Array.from(curFiles),
        commands: Array.from(curCmds),
        model: st?.main?.model || '',
        tokens: curTokens,
        conversationId: convId,
      });
      if (rec && readSemanticCache(dataDir).entries.length > beforeCount) added += 1;
    };

    for (const s of steps) {
      if (s.type === 'USER_INPUT' && s.source === 'USER_EXPLICIT') {
        flush();
        curPrompt = stripPromptNoise(s.content || '');
        curAnswer = '';
        curTokens = 0;
        curFiles.clear();
        curCmds.clear();
      } else if (s.type === 'PLANNER_RESPONSE' && curPrompt) {
        curTokens += (Number(s.input_tokens) || 0) + (Number(s.output_tokens) || 0);
        if (s.content) curAnswer = String(s.content);
        for (const tc of s.tool_calls ?? []) {
          const a = normalizeArgs(tc?.args ?? {});
          const p = clean(a.Path || a.AbsolutePath || a.TargetFile || a.file_path || '');
          if (p) curFiles.add(p);
          if (tc.name === 'run_command' && (a.toolSummary || a.description)) {
            curCmds.add(clean(a.toolSummary || a.description));
          }
        }
      }
    }
    flush();
  }

  return { scanned, added, totalEntries: readSemanticCache(dataDir).entries.length };
}
