#!/usr/bin/env node
/**
 * CLI helper invoked by the `/muka` skill or directly by users to inspect and toggle Muka settings,
 * view daily recaps, check recent delete-guard blocks, or print weekly efficiency reports.
 */

import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  LOG_DAYS_KEPT,
  readConfig,
  readConversationState,
  readLogDay,
  readLogDays,
  resolveDataDir,
  writeConfig,
  writeConversationState,
} from './store.mjs';
import {
  clearSemanticCache,
  lookupSemanticCache,
  readSemanticCache,
  seedSemanticCacheFromHistory,
} from './cache.mjs';
import { efficiencyReport, recapText } from './rules.mjs';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const two = (n) => String(n).padStart(2, '0');
const usd = (n) => (n === undefined || n === null ? 'none' : n > 0 && n < 0.01 ? '<$0.01' : `$${Number(n).toFixed(2)}`);

function discoverAppData() {
  if (process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR) {
    const parts = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR.split(/[/\\]/);
    const idx = parts.lastIndexOf('sidecar_data');
    if (idx > 0) return parts.slice(0, idx).join('/');
  }
  const candidates = [
    join(homedir(), '.gemini', 'antigravity'),
    join(homedir(), '.gemini', 'antigravity-ide'),
    join(homedir(), '.gemini', 'antigravity-cli'),
  ];
  return candidates.find((p) => existsSync(join(p, 'brain'))) ?? candidates[0];
}

function statusText(cfg) {
  return [
    'SENTRY Overwatch (Antigravity)',
    `- Panel sidecar: ${cfg.enabled ? 'on' : 'off'} (/sentry on, /sentry off)`,
    `- Smart rules: ${cfg.smart ? 'on' : 'off'} (/sentry smart, /sentry smart off)`,
    `- Delete guard: ${cfg.guard ? 'on' : 'off'} (/sentry guard on, /sentry guard off)`,
    `- Pings: ${cfg.pings ? 'on' : 'off'} (/sentry ping on, /sentry ping off)`,
    `- Motion: ${cfg.motion ? 'on' : 'off'} (/sentry motion on, /sentry motion off)`,
    `- Waste nudges: ${cfg.nudges ? 'on' : 'off'} (/sentry nudges on, /sentry nudges off)`,
    `- Model guard: ${cfg.models ? 'on' : 'off'} (/sentry models on, /sentry models off)`,
    `- Semantic cache: ${cfg.memCache !== false ? 'on' : 'off'} (/sentry cache status|on|off|seed|search|clear)`,
    `- Budget: ${cfg.budget ? `${usd(cfg.budget)} per prompt` : 'none'} (/sentry budget 5, /sentry budget off)`,
    '- Report: /sentry report [days] (last 7-14 days spend, cache rate, waste caught, sizing, tips)',
    '- Recap: /sentry recap [yesterday]',
    '- Both panel and rules at once: /sentry all on, /sentry all off',
  ].join('\n');
}

function latestConvId(dataDir) {
  const dir = join(dataDir, 'state');
  if (!existsSync(dir)) return undefined;
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({ name: f, mtime: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  return files[0]?.name.replace(/\.json$/, '');
}

export function runCli(args, { dataDir, conversationId } = {}) {
  const appData = discoverAppData();
  const dir = dataDir ?? resolveDataDir({ appData });
  const words = String(args ?? '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const cfg = readConfig(dir);

  if (words.length === 0 || words[0] === 'status') {
    return statusText(cfg);
  }

  if (words[0] === 'budget') {
    if (words[1] === 'off') {
      writeConfig(dir, { budget: null });
      return 'SENTRY budget off: no spending cap on prompts.';
    }
    const n = Number(String(words[1] ?? '').replace('$', ''));
    if (!Number.isFinite(n) || n <= 0) {
      return `SENTRY budget is ${cfg.budget ? usd(cfg.budget) : 'off'} per prompt. Use /sentry budget 5, or /sentry budget off.`;
    }
    writeConfig(dir, { budget: n });
    return `SENTRY budget: ${usd(n)} per prompt. At 70% agents are told to wrap up; at 100%, to stop starting helpers and report.`;
  }

  if (words[0] === 'guard' && words[1] === 'last') {
    const conv = conversationId || latestConvId(dir);
    if (!conv) return 'No deletes recorded yet.';
    const st = readConversationState(dir, conv);
    const recent = (st.notices ?? []).filter((n) => String(n.kind).startsWith('delete')).slice(-5);
    if (recent.length === 0) return 'No deletes recorded since alerts were last cleared.';
    return recent
      .map((n) => {
        const d = new Date(n.at);
        return `- ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())} · ${String(n.kind).replace('delete-', '')} · ${n.agent}: ${n.text}`;
      })
      .join('\n');
  }

  if (words[0] === 'guard') {
    if (words[1] !== undefined && words[1] !== 'on' && words[1] !== 'off') {
      return `SENTRY delete guard is ${cfg.guard ? 'on' : 'off'}. Use /sentry guard on or /sentry guard off.`;
    }
    const want = words[1] === 'on' ? true : words[1] === 'off' ? false : !cfg.guard;
    writeConfig(dir, { guard: want });
    return want
      ? 'SENTRY delete guard on: shell commands that delete files trigger confirmation first.'
      : 'SENTRY delete guard off: deletes follow Antigravity default command policy (still logged in Alerts & Changes).';
  }

  if (words[0] === 'ping' || words[0] === 'pings') {
    if (words[1] !== undefined && words[1] !== 'on' && words[1] !== 'off') {
      return `SENTRY pings are ${cfg.pings ? 'on' : 'off'}. Use /sentry ping on or /sentry ping off.`;
    }
    const want = words[1] === 'on' ? true : words[1] === 'off' ? false : !cfg.pings;
    writeConfig(dir, { pings: want });
    return want ? 'SENTRY pings on: desktop notification when a long task (>=2m) finishes.' : 'SENTRY pings off.';
  }

  if (words[0] === 'smart') {
    const want = words[1] !== 'off';
    writeConfig(dir, { smart: want });
    return want
      ? 'SENTRY smart on: coordination rules apply from the next invocation and in every new chat.'
      : 'SENTRY smart off: coordination rules paused here and in new chats.';
  }

  if (words[0] === 'models') {
    const want = words[1] === 'on' ? true : words[1] === 'off' ? false : !cfg.models;
    writeConfig(dir, { models: want });
    return want
      ? 'SENTRY model guard on: Explore/research kept on flash_lite, code builders never on flash_lite.'
      : 'SENTRY model guard off: helpers run on whichever model was requested.';
  }

  if (words[0] === 'nudge' || words[0] === 'nudges') {
    const want = words[1] === 'on' ? true : words[1] === 'off' ? false : !cfg.nudges;
    writeConfig(dir, { nudges: want });
    return want
      ? 'SENTRY nudges on: re-reads, retry loops, huge outputs, and >70% context are flagged inline.'
      : 'SENTRY nudges off: waste nudges are paused.';
  }

  if (words[0] === 'motion' || words[0] === 'animations') {
    const want = words[1] === 'on' ? true : words[1] === 'off' ? false : !cfg.motion;
    writeConfig(dir, { motion: want });
    return want ? 'SENTRY motion on: panel animations enabled (unless prefers-reduced-motion is set).' : 'SENTRY motion off: panel animations paused.';
  }

  if (words[0] === 'recap') {
    const isYesterday = words[1] === 'yesterday';
    const t = Date.now() - (isYesterday ? 24 * 3600 * 1000 : 0);
    const entries = readLogDay(dir, t);
    const d = new Date(t);
    const label = `${isYesterday ? 'yesterday' : 'today'} (${DAYS[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1})`;
    return recapText(entries, label);
  }

  if (words[0] === 'cache') {
    const sub = words[1] || 'status';
    if (sub === 'on' || sub === 'off') {
      const want = sub === 'on';
      writeConfig(dir, { memCache: want });
      return want
        ? 'SENTRY Semantic Cache ON: completed tasks are indexed and similar future prompts reuse cached files/takeaways automatically.'
        : 'SENTRY Semantic Cache OFF.';
    }
    if (sub === 'seed') {
      const res = seedSemanticCacheFromHistory(appData, dir);
      return `Seeded SENTRY Semantic Cache: scanned ${res.scanned} root chats, added ${res.added} new tasks (${res.totalEntries} total cached).`;
    }
    if (sub === 'clear') {
      clearSemanticCache(dir);
      return 'Cleared SENTRY Semantic Cache.';
    }
    if (sub === 'search' || sub === 'lookup') {
      const query = String(args).trim().replace(/^cache\s+(search|lookup)\s+/i, '').trim();
      if (!query) return 'Usage: /sentry cache search "<query>"';
      const hits = lookupSemanticCache(dir, { prompt: query, limit: 5, minScore: 0.1, minTokens: 1, recordHit: false });
      if (hits.length === 0) return `No cached tasks matched "${query}".`;
      return hits
        .map((h, idx) => `${idx + 1}. [${Math.round(h.score * 100)}%] "${h.entry.prompt}" (${h.entry.hits} hits · ${(h.entry.files || []).slice(0, 4).join(', ')})`)
        .join('\n');
    }
    const c = readSemanticCache(dir);
    return [
      `SENTRY Semantic Memory Cache (${cfg.memCache !== false ? 'ON' : 'OFF'})`,
      `- Cached tasks: ${c.entries.length}`,
      `- Reuse hits: ${c.stats.totalHits} (~${Math.round((c.stats.totalSavedTokens || 0) / 1000)}k tokens saved)`,
      `- Storage: ${dir}/semantic-cache.json`,
      ...c.entries.slice(-5).reverse().map((e) => `  • "${e.prompt}" (${e.hits || 0} hits · ${(e.files || []).slice(0, 3).join(', ') || 'fact'})`),
    ].join('\n');
  }

  if (words[0] === 'report') {
    const days = Math.min(LOG_DAYS_KEPT, Math.max(1, Number(words[1]) || 7));
    return efficiencyReport(readLogDays(dir, days), days);
  }

  if (words[0] === 'all') {
    const want = words[1] !== 'off';
    writeConfig(dir, { enabled: want, smart: want });
    return want ? 'SENTRY on: panel sidecar and smart coordination rules enabled.' : 'SENTRY off: panel sidecar and smart coordination rules disabled.';
  }

  if (words[0] === 'steer' && words.length >= 2) {
    const conv = conversationId || latestConvId(dir);
    if (!conv) return 'No active conversation state found to steer.';
    const text = String(args).trim().replace(/^steer\s+/i, '').trim();
    const st = readConversationState(dir, conv);
    st.steer = [...(st.steer ?? []), { id: `steer-${Date.now()}`, text, to: 'main', toLabel: 'Main', at: Date.now() }].slice(-20);
    writeConversationState(dir, conv, st);
    return `Queued steering note for Main: "${text}"`;
  }

  if (words[0] === 'on' || words[0] === 'off') {
    const want = words[0] === 'on';
    writeConfig(dir, { enabled: want });
    return want ? 'SENTRY panel enabled.' : 'SENTRY panel paused.';
  }

  return statusText(cfg);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const argStr = process.argv.slice(2).join(' ');
  process.stdout.write(`${runCli(argStr)}\n`);
}
