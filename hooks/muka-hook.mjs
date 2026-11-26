/**
 * Antigravity lifecycle hook entrypoint for Muka.
 * Handles SessionStart, PreInvocation, PreToolUse, PostToolUse, PostInvocation, and Stop.
 */

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  addNotice,
  appendLogEntry,
  CHANGES_KEPT,
  EDITS_KEPT,
  ensureDataPointer,
  newConversationState,
  PLUGIN_ROOT,
  pruneLogs,
  readConfig,
  readConversationState,
  readJsonSafe,
  readLogDays,
  resolveDataDir,
  STEPS_KEPT,
  ACTIVITY_KEPT,
  writeConversationState,
  writeJsonAtomic,
} from '../lib/store.mjs';
import {
  baseName,
  blastSummary,
  clean,
  clip,
  defaultDialect,
  findDeletes,
  findRisks,
  isOutside,
} from '../lib/shell.mjs';
import {
  contextNudge,
  guardModel,
  helperBrief,
  levelOf,
  LONG_TASK_MS,
  looksLarge,
  MUKA_CORE,
  MUKA_LARGE,
  newWasteState,
  READERS,
  routeTaskToModel,
  sizeIn,
  sizingNote,
  spawnLimit,
  wasteCheck,
  BUDGET_STOP,
  BUDGET_WRAP,
} from '../lib/rules.mjs';
import {
  appDataFromTranscript,
  cacheRate,
  editDiff,
  estimateUsd,
  modelFamily,
  normalizeArgs,
  parsePlanMarkdown,
  parseTranscript,
  planBudget,
  stepLabel,
  totalTokens,
} from '../lib/metrics.mjs';
import {
  formatCacheHitInjection,
  lookupSemanticCache,
  recordTaskToCache,
} from '../lib/cache.mjs';

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(''));
  });
}

function readParents(dataDir) {
  return readJsonSafe(join(dataDir, 'parents.json'), {});
}

function writeParents(dataDir, map) {
  writeJsonAtomic(join(dataDir, 'parents.json'), map);
}

function getToolPath(args) {
  return (
    args.Path ||
    args.AbsolutePath ||
    args.TargetFile ||
    args.file_path ||
    args.notebook_path ||
    ''
  );
}

function isFileEditTool(name) {
  return [
    'edit_file',
    'write_file',
    'replace_file_content',
    'multi_replace_file_content',
    'write_to_file',
    'Edit',
    'Write',
    'NotebookEdit',
    'MultiEdit',
  ].includes(name);
}

function recordChange(state, path, agent, tool, args) {
  const key = clean(path);
  if (!key) return;
  const made = editDiff(tool, args);
  const edit = made ? { at: Date.now(), agent, tool, diff: made.diff, isCut: made.isCut || undefined } : undefined;
  const list = state.changes ?? [];
  const idx = list.findIndex((c) => c.path === key);
  if (idx >= 0) {
    const cur = list[idx];
    const agents = cur.agents.includes(agent) ? cur.agents : [...cur.agents, agent];
    const edits = edit ? [...(cur.edits ?? []), edit].slice(-EDITS_KEPT) : cur.edits;
    list[idx] = { ...cur, count: cur.count + 1, at: Date.now(), agents, edits };
  } else {
    list.push({ path: key, agents: [agent], count: 1, at: Date.now(), edits: edit ? [edit] : [] });
  }
  state.changes = list.slice(-CHANGES_KEPT);
}

function recordStep(state, step) {
  state.main.current = step;
  state.main.isWorking = true;
  state.main.stepCount = (state.main.stepCount ?? 0) + 1;
  state.activity = [...(state.activity ?? []), { ...step, agent: 'Main' }].slice(-ACTIVITY_KEPT);
}

function syncSubagentsFromTranscript(dataDir, state, tx, parentConvId) {
  if (!tx?.spawnedIds?.length) return;
  const parents = readParents(dataDir);
  let dirtyParents = false;

  for (const childId of tx.spawnedIds) {
    if (!childId || childId === parentConvId) continue;
    const existing = state.agents.find((a) => a.id === childId);
    if (!existing) {
      const pending = (state._pendingSpawns ?? []).shift();
      const agent = {
        id: childId,
        parentId: parentConvId,
        type: pending?.type || 'subagent',
        description: pending?.description || '',
        model: pending?.model || 'inherit',
        ...(pending?.guardedFrom ? { guardedFrom: pending.guardedFrom } : {}),
        status: 'running',
        startedAt: pending?.startedAt || Date.now(),
        steps: [],
        stepCount: 0,
      };
      state.agents.push(agent);
      parents[childId] = {
        parentId: parentConvId,
        type: agent.type,
        model: agent.model,
        startedAt: agent.startedAt,
      };
      dirtyParents = true;
    }
  }
  if (dirtyParents) writeParents(dataDir, parents);
}

function buildAncestorAgents(dataDir, convId) {
  const parents = readParents(dataDir);
  const out = [];
  const seen = new Set();
  for (const [id, meta] of Object.entries(parents)) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, parentId: meta.parentId, type: meta.type, status: 'running' });
  }
  // Check parent's state for authoritative subagent statuses.
  const myMeta = parents[convId];
  const rootId = (() => {
    let cur = convId;
    for (let i = 0; i < 6 && parents[cur]?.parentId; i++) cur = parents[cur].parentId;
    return cur;
  })();
  if (rootId && rootId !== convId) {
    const rootState = readConversationState(dataDir, rootId);
    for (const a of rootState.agents ?? []) {
      const idx = out.findIndex((x) => x.id === a.id);
      if (idx >= 0) out[idx] = a;
      else out.push(a);
    }
  }
  return { parents, myMeta, list: out };
}

function checkBudgetAndQueue(state, cfg) {
  const budget = state.main.promptBudget ?? cfg.budget;
  if (!budget || budget <= 0) return [];
  const spent = Math.max(0, (state.main.costUsd ?? 0) - (state.main.promptCostStart ?? 0));
  const pct = spent / budget;
  const stage = state.main.budgetStage ?? 0;
  const next = pct >= 1 ? 100 : pct >= 0.7 ? 70 : 0;
  if (next <= stage) return [];
  state.main.budgetStage = next;
  const text = next === 100 ? BUDGET_STOP : BUDGET_WRAP;
  addNotice(
    state,
    'cost',
    'SENTRY',
    `Budget ${next}%: $${spent.toFixed(2)} of $${budget.toFixed(2)}.`,
  );
  return [text];
}

function playPing(title, body) {
  const wav = join(PLUGIN_ROOT, 'assets', 'ping.wav');
  try {
    if (process.platform === 'win32') {
      const cmd = existsSync(wav)
        ? `(New-Object Media.SoundPlayer '${wav.replace(/'/g, "''")}').PlaySync()`
        : '[System.Media.SystemSounds]::Asterisk.Play()';
      const child = spawn('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', cmd], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    } else if (process.platform === 'darwin') {
      const escaped = clean(body).replace(/"/g, '\\"');
      const child = spawn(
        'osascript',
        ['-e', `display notification "${escaped}" with title "${title}"`],
        { detached: true, stdio: 'ignore' },
      );
      child.unref();
    }
  } catch {
    // Best-effort notification.
  }
}

function refreshMainMetrics(state, input, cfg) {
  const tx = parseTranscript(input.transcriptPath, input.modelName || state.main.model || 'pro');
  if (!tx) return null;
  const model = input.modelName || state.main.model || 'pro';
  state.main.model = model;
  state.main.usage = tx.usage;
  state.main.ctxTokens = tx.ctxTokens;
  state.main.ctxWindow = tx.ctxWindow;
  state.main.ctxPercent = tx.ctxPercent;
  const usdEst = estimateUsd(tx.usage, model);
  state.main.costUsd = usdEst;
  const fam = modelFamily(model);
  if (usdEst > 0) state.main.spendByModel = { [fam]: usdEst };

  if (tx.ctxPercent !== undefined) {
    if ((state.lastCtxPct ?? 0) - tx.ctxPercent >= 25) {
      state.largeSent = false;
      state.wasteState.reads = {};
    }
    state.lastCtxPct = tx.ctxPercent;
  }

  if (tx.lastPlannerText && !state.promptStats.size) {
    const s = sizeIn(tx.lastPlannerText);
    if (s) state.promptStats.size = s;
  }

  const budgetNotes = checkBudgetAndQueue(state, cfg);
  if (budgetNotes.length > 0) {
    state.wasteState.pendingMain = [...(state.wasteState.pendingMain ?? []), ...budgetNotes];
  }
  if (cfg.nudges) {
    const ctxMsg = contextNudge(state.wasteState, tx.ctxPercent, tx.ctxTokens);
    if (ctxMsg) {
      state.wasteState.pendingMain = [...(state.wasteState.pendingMain ?? []), ctxMsg];
      addNotice(state, 'waste', 'Main', `context ~${Math.round(tx.ctxPercent ?? 0)}% full`);
    }
  }
  return tx;
}

export async function handleHookEvent(input) {
  const event = input?.hookEventName;
  const convId = input?.conversationId || 'session';
  const appData = appDataFromTranscript(input?.transcriptPath);
  const dataDir = resolveDataDir({ pluginData: process.env.PLUGIN_DATA, appData });
  ensureDataPointer(dataDir, appData);

  const cfg = readConfig(dataDir);
  const state = readConversationState(dataDir, convId);
  state.appData = appData || state.appData;
  state.cwd = input?.cwd || state.cwd;
  state.workspacePaths = input?.workspacePaths || state.workspacePaths;
  if (input?.modelName) state.main.model = input.modelName;

  if (event === 'SessionStart') {
    pruneLogs(dataDir);
    const { myMeta } = buildAncestorAgents(dataDir, convId);
    if (cfg.smart && !myMeta) {
      state.rulesSent = true;
      writeConversationState(dataDir, convId, state);
      const tune = sizingNote(readLogDays(dataDir, 7));
      const text = tune ? `${MUKA_CORE}\n\n${tune}` : MUKA_CORE;
      return { injectSteps: [{ systemMessage: { systemMessage: text } }] };
    }
    writeConversationState(dataDir, convId, state);
    return {};
  }

  if (event === 'PreInvocation') {
    const { myMeta } = buildAncestorAgents(dataDir, convId);
    const tx = refreshMainMetrics(state, input, cfg);
    const userText = String(input.lastUserInput ?? '').trim();
    const newestUserStep = tx?.newestUserStepIdx ?? -1;
    const isNewPrompt =
      (userText !== '' && userText !== state.lastUserInput) ||
      (!state.main.isWorking && newestUserStep > (state.lastUserStepIdx ?? -1));
    if (isNewPrompt) {
      state.lastUserInput = userText;
      if (newestUserStep >= 0) state.lastUserStepIdx = newestUserStep;
      state.agents = (state.agents ?? []).filter((a) => a.status === 'running');
      state.changes = [];
      state.activity = [];
      state.promptStats = { wasteCount: 0, wasteTokens: 0, savedTokens: 0, savedActions: 0, cacheHits: 0, guarded: 0, size: undefined };
      state.main.current = undefined;
      state.main.isWorking = true;
      state.main.stepCount = 0;
      state.main.turnStartedAt = Date.now();
      state.main.turnEndedAt = undefined;
      state.main.prompt = clip(clean(userText), 120);
      state.main.promptCostStart = state.main.costUsd ?? 0;
      state.main.promptBudget = undefined;
      state.main.budgetStage = 0;
      state._pendingSpawns = [];
    } else {
      state.main.isWorking = true;
    }

    const inject = [];

    // Retroactively inject SENTRY's token-saving rules if this chat started before SENTRY was enabled.
    if (cfg.smart && !myMeta && !state.rulesSent) {
      state.rulesSent = true;
      inject.push({ systemMessage: { systemMessage: MUKA_CORE } });
    }

    // Automatic Semantic Memory Cache lookup on new root prompts: reuse similar solved tasks to save tokens.
    if (isNewPrompt && cfg.memCache !== false && !myMeta && userText) {
      const proj = input.workspacePaths?.[0]
        ? baseName(input.workspacePaths[0])
        : input.cwd
          ? baseName(input.cwd)
          : '';
      const cacheHits = lookupSemanticCache(dataDir, { prompt: userText, project: proj, cwd: input.cwd, recordHit: true });
      if (cacheHits.length > 0) {
        const hitMsg = formatCacheHitInjection(cacheHits);
        if (hitMsg) inject.push({ systemMessage: { systemMessage: hitMsg } });
        const estTok = cacheHits.reduce((n, h) => n + (h.estSavedTokens || 0), 0);
        state.promptStats.cacheHits = (state.promptStats.cacheHits ?? 0) + cacheHits.length;
        state.promptStats.savedTokens = (state.promptStats.savedTokens ?? 0) + estTok;
        state.promptStats.savedActions = (state.promptStats.savedActions ?? 0) + 1;
        addNotice(
          state,
          'cache-hit',
          'SENTRY',
          `Semantic Cache HIT (${Math.round(cacheHits[0].score * 100)}%): "${clip(cacheHits[0].entry.prompt, 46)}" · saved ~${Math.round(estTok / 1000)}k tok`,
        );
      }
    }

    // Remind heavy-context chats on each new prompt to batch & offload instead of burning full context per solo step.
    if (isNewPrompt && cfg.smart && !myMeta && (state.main.ctxTokens ?? 0) >= 150_000) {
      const ctxK = Math.round((state.main.ctxTokens ?? 0) / 1000);
      inject.push({
        systemMessage: {
          systemMessage: `SENTRY Token Saver: This chat has ~${ctxK}k context tokens. Every tool turn re-bills ~${ctxK}k tokens. Batch shell commands, use StartLine/EndLine on read_file, and offload multi-step searches/builds to flash_lite/flash helpers.`,
        },
      });
    }

    // Large-task playbook once per conversation (or after compaction) for root conversations.
    if (cfg.smart && !myMeta && !state.largeSent && looksLarge(userText)) {
      state.largeSent = true;
      inject.push({
        systemMessage: {
          systemMessage: `SENTRY: this looks like a large task. Full steps from the coordination rules:\n\n${MUKA_LARGE}`,
        },
      });
    }

    // Drain any queued user steer notes for Main.
    const waitingSteer = (state.steer ?? []).filter((n) => n.deliveredAt === undefined && n.to === 'main');
    if (waitingSteer.length > 0) {
      const now = Date.now();
      const ids = new Set(waitingSteer.map((n) => n.id));
      state.steer = state.steer.map((n) => (ids.has(n.id) ? { ...n, deliveredAt: now } : n));
      for (const note of waitingSteer) {
        inject.push({
          systemMessage: {
            systemMessage: `A note from the user, sent from the SENTRY panel while you were working. Take it into account from now on and keep going: "${clip(clean(note.text), 1000)}"`,
          },
        });
      }
    }

    // Drain any queued waste / context / budget nudges.
    const pendingNudges = (state.wasteState?.pendingMain ?? []).splice(0);
    for (const nudge of pendingNudges) {
      inject.push({ systemMessage: { systemMessage: nudge } });
    }

    writeConversationState(dataDir, convId, state);
    return inject.length > 0 ? { injectSteps: inject, terminationBehavior: '' } : {};
  }

  if (event === 'PreToolUse') {
    const tc = input.toolCall ?? {};
    const tool = tc.name ?? '';
    const args = normalizeArgs(tc.args ?? {});

    // Active Token-Saver Guards: prevent duplicate unchanged file re-reads and 3rd identical failing retries.
    if (cfg.nudges) {
      state.promptStats = state.promptStats ?? { wasteCount: 0, wasteTokens: 0, savedTokens: 0, savedActions: 0, guarded: 0 };
      const wpath = (p) => String(p ?? '').replace(/\\/g, '/').toLowerCase();

      if (tool === 'read_file' || tool === 'view_file' || tool === 'Read') {
        const readPath = getToolPath(args);
        if (readPath) {
          const rStart = args.StartLine ?? args.offset ?? '';
          const rEnd = args.EndLine ?? args.limit ?? '';
          const rByte = args.ByteOffset ?? '';
          const rKey = `main|${wpath(readPath)}|${String(rStart)}|${String(rEnd)}|${String(rByte)}`;
          const before = state.wasteState?.reads?.[rKey];
          const wrote = state.wasteState?.writes?.[wpath(readPath)] ?? 0;
          const turnStart = state.main.turnStartedAt ?? 0;
          if (before !== undefined && before >= turnStart && before > wrote) {
            let fBytes = 4000;
            try {
              if (existsSync(readPath)) fBytes = statSync(readPath).size;
            } catch {
              // Use default byte estimate if stat fails.
            }
            const estSaved = Math.max(800, Math.min(12_000, Math.round(fBytes / 4)));
            state.promptStats.savedTokens = (state.promptStats.savedTokens ?? 0) + estSaved;
            state.promptStats.savedActions = (state.promptStats.savedActions ?? 0) + 1;
            addNotice(state, 'saved', 'Main', `Blocked duplicate read of ${baseName(readPath)} (saved ~${Math.round(estSaved / 1000)}k tok)`);
            writeConversationState(dataDir, convId, state);
            return {
              decision: 'deny',
              reason: `SENTRY Token Saver: You already read ${baseName(readPath)} (same line range) earlier in this turn and no edit touched it since. Reuse the content already in your context to save ~${Math.round(estSaved / 1000)}k tokens.`,
            };
          }
        }
      }

      if (!['invoke_subagent', 'swarm', 'send_message', 'manage_task', 'manage_subagents'].includes(tool)) {
        const cmd =
          typeof args.CommandLine === 'string'
            ? clean(args.CommandLine)
            : typeof args.command === 'string'
              ? clean(args.command)
              : undefined;
        const failKey = `main|${tool}|${cmd ?? JSON.stringify(args).slice(0, 2000)}`;
        const failCount = state.wasteState?.fails?.[failKey] ?? 0;
        if (failCount >= 2) {
          const estSaved = Math.max(2000, Math.round((state.main.ctxTokens || 12_000) * 0.25));
          state.promptStats.savedTokens = (state.promptStats.savedTokens ?? 0) + estSaved;
          state.promptStats.savedActions = (state.promptStats.savedActions ?? 0) + 1;
          addNotice(state, 'saved', 'Main', `Blocked identical failing ${tool} retry #${failCount + 1} (saved ~${Math.round(estSaved / 1000)}k tok)`);
          writeConversationState(dataDir, convId, state);
          return {
            decision: 'deny',
            reason: `SENTRY Token Saver: This exact ${tool} call has already failed ${failCount} times with identical arguments. Change your command or approach instead of burning tokens on an identical retry.`,
          };
        }
      }
    }

    if (tool === 'run_command') {
      const cmd = String(args.CommandLine ?? args.command ?? '');
      if (!cmd) return null;
      const plans = findDeletes(cmd, defaultDialect());
      if (plans.length > 0 && cfg.guard) {
        const summary = await blastSummary(plans, input.cwd).catch(() =>
          clip(clean(plans.map((p) => p.command).join('; ')), 200),
        );
        addNotice(state, 'delete-confirmed', 'Main', `${summary} (asked confirmation)`);
        writeConversationState(dataDir, convId, state);
        return {
          decision: 'force_ask',
          reason: `SENTRY Delete Guard — ${summary}`,
        };
      }
      return null;
    }

    if (tool === 'invoke_subagent' || tool === 'swarm') {
      const isSwarm = tool === 'swarm';
      const action = isSwarm ? String(args.action ?? '').toLowerCase() : 'add';
      if (isSwarm && action !== 'add' && action !== 'model') return null;

      const { myMeta, list } = buildAncestorAgents(dataDir, convId);
      const localList = [...(state.agents ?? []), ...list.filter((a) => !state.agents.some((s) => s.id === a.id))];

      if (action === 'add') {
        const typeName = isSwarm ? String(args.name ?? 'worker') : String(args.TypeName ?? 'subagent');
        const isSwarmRole = isSwarm && /^(narrator|monitor)(-\d+)?$/i.test(typeName);
        if (cfg.smart && !isSwarmRole) {
          const limit = spawnLimit(localList, myMeta ? convId : undefined, myMeta?.type);
          if (limit) {
            addNotice(state, 'waste', myMeta?.type || 'Main', `refused ${typeName} spawn: ${limit.replace(/^(SENTRY|Muka):\s*/i, '')}`);
            writeConversationState(dataDir, convId, state);
            return { decision: 'deny', reason: limit };
          }
        }

        const overwrite = {};
        const reqModel = isSwarm ? args.model : args.Model;
        const promptField = isSwarm ? 'brief' : 'Prompt';
        const rawPrompt = String(args[promptField] ?? '');
        const decision = routeTaskToModel({
          prompt: rawPrompt,
          role: isSwarm ? args.name : args.Role || typeName,
          type: typeName,
          requestedModel: reqModel || 'auto',
        });
        let guardedFrom;
        if (cfg.models) {
          const want = guardModel(typeName, reqModel, rawPrompt, isSwarm);
          if (want && want !== reqModel) {
            guardedFrom = reqModel || 'inherit';
            if (isSwarm) overwrite.model = want;
            else overwrite.Model = want;
            state.promptStats.guarded = (state.promptStats.guarded ?? 0) + 1;
            const why = !reqModel || reqModel === 'inherit' || reqModel === 'auto' ? 'SENTRY auto-routed' : 'SENTRY model guard';
            addNotice(state, 'waste', typeName, `${guardedFrom} → ${want} (${why})`);
          }
        }
        const assignedProfile = isSwarm ? overwrite.model ?? reqModel ?? decision.swarmModel : decision.swarmModel;
        if (
          cfg.smart &&
          !READERS.has(typeName) &&
          !isSwarmRole &&
          rawPrompt &&
          !rawPrompt.includes("SENTRY (the user's coordination rules)") &&
          !rawPrompt.includes("Muka (the user's coordination rules)")
        ) {
          const lvl = levelOf(localList, myMeta ? convId : undefined);
          overwrite[promptField] = `${rawPrompt}\n\n${helperBrief(lvl, assignedProfile)}`;
        } else if (rawPrompt && !isSwarm && assignedProfile && !rawPrompt.includes('SENTRY Assigned Model Profile:') && assignedProfile.includes('neon')) {
          overwrite[promptField] = `${rawPrompt}\n\nSENTRY Assigned Model Profile: ${assignedProfile}`;
        }

        state._pendingSpawns = [
          ...(state._pendingSpawns ?? []),
          {
            id: tc.id,
            type: typeName,
            description: clean(isSwarm ? args.brief ?? args.name : args.Role ?? args.Prompt),
            model: assignedProfile || (isSwarm ? overwrite.model ?? reqModel : overwrite.Model ?? reqModel) || 'inherit',
            guardedFrom,
            startedAt: Date.now(),
          },
        ].slice(-12);

        writeConversationState(dataDir, convId, state);
        if (Object.keys(overwrite).length > 0) {
          return { decision: 'allow', overwrite };
        }
        return null;
      }

      if (action === 'model' && cfg.models) {
        const typeName = String(args.name ?? '');
        const want = guardModel(typeName, args.model, '', true);
        if (want && want !== args.model) {
          addNotice(state, 'waste', typeName || 'swarm', `model switch ${args.model} -> ${want} (SENTRY model guard)`);
          writeConversationState(dataDir, convId, state);
          return { decision: 'allow', overwrite: { model: want } };
        }
      }
      return null;
    }

    return null;
  }

  if (event === 'PostToolUse') {
    const tc = input.toolCall ?? {};
    const tool = tc.name ?? 'tool';
    const args = normalizeArgs(tc.args ?? {});
    const isErr = Boolean(input.error);

    const step = {
      id: tc.id,
      tool,
      label: stepLabel(tool, args),
      at: Date.now(),
      ...(isErr ? { outcome: 'error' } : {}),
    };
    recordStep(state, step);

    if (isErr) {
      addNotice(state, 'error', 'Main', `${step.label} failed: ${clip(clean(input.error), 100)}`);
    } else {
      const path = getToolPath(args);
      if (path && isFileEditTool(tool)) {
        recordChange(state, path, 'Main', tool, args);
        if (isOutside(path, input.workspacePaths ?? input.cwd)) {
          addNotice(state, 'outside', 'Main', `${tool} ${path} is outside workspace`);
        }
        if (baseName(path).toLowerCase() === 'plan.md') {
          const text = String(args.Content ?? args.Replacement ?? args.content ?? args.new_string ?? '');
          const b = planBudget(text);
          if (b !== undefined) state.main.promptBudget = b;
          const fullText = existsSync(path) ? readFileSync(path, 'utf-8') : text;
          const parsedPlan = parsePlanMarkdown(fullText);
          if (parsedPlan) state.main.plan = parsedPlan;
        }
      }

      if (tool === 'run_command') {
        const cmd = String(args.CommandLine ?? args.command ?? '');
        const dialect = defaultDialect();
        for (const why of findRisks(cmd, dialect)) {
          addNotice(state, 'risky', 'Main', `${clip(clean(cmd), 100)}: ${why}`);
        }
        if (!cfg.guard) {
          const plans = findDeletes(cmd, dialect);
          if (plans.length > 0) {
            addNotice(state, 'delete-unasked', 'Main', `${clip(clean(plans.map((p) => p.command).join('; ')), 120)} (guard off)`);
          }
        }
      }
    }

    const tx = refreshMainMetrics(state, input, cfg);
    if (tx) syncSubagentsFromTranscript(dataDir, state, tx, convId);

    if (cfg.nudges) {
      const outLen = tx?.lastGenericLen ?? 0;
      const hits = wasteCheck(state.wasteState, {
        agent: 'main',
        tool,
        args,
        isError: isErr,
        textLen: outLen,
        at: Date.now(),
      });
      for (const h of hits) {
        state.promptStats.wasteCount = (state.promptStats.wasteCount ?? 0) + 1;
        state.promptStats.wasteTokens = (state.promptStats.wasteTokens ?? 0) + h.tokens;
        state.wasteState.pendingMain = [...(state.wasteState.pendingMain ?? []), h.nudge];
        addNotice(state, 'waste', 'Main', `${h.notice} (~${Math.round(h.tokens / 1000)}k tok)`);
      }
      const myMeta = readParents(dataDir)[convId];
      if (!myMeta && (state.main.ctxTokens ?? 0) >= 120_000 && (state.agents ?? []).length === 0 && (state.main.stepCount === 8 || state.main.stepCount === 16)) {
        const ctxK = Math.round((state.main.ctxTokens ?? 0) / 1000);
        const msg = `SENTRY Token Saver: You've run ${state.main.stepCount} solo steps at ${ctxK}k context (each step re-bills ${ctxK}k tokens). Delegate remaining exploration/builds to Explore (flash_lite) or builder (flash), or batch commands.`;
        state.wasteState.pendingMain = [...(state.wasteState.pendingMain ?? []), msg];
        addNotice(state, 'waste', 'Main', `${state.main.stepCount} solo steps at ${ctxK}k ctx — delegate to save tokens`);
      }
    }

    writeConversationState(dataDir, convId, state);
    return {};
  }

  if (event === 'PostInvocation') {
    const tx = refreshMainMetrics(state, input, cfg);
    if (tx) syncSubagentsFromTranscript(dataDir, state, tx, convId);
    writeConversationState(dataDir, convId, state);
    return {};
  }

  if (event === 'Stop') {
    const { myMeta } = buildAncestorAgents(dataDir, convId);
    const tx = refreshMainMetrics(state, input, cfg);
    if (tx) syncSubagentsFromTranscript(dataDir, state, tx, convId);

    state.main.isWorking = false;
    state.main.turnEndedAt = Date.now();
    const durationMs =
      state.main.turnStartedAt !== undefined ? Math.max(0, state.main.turnEndedAt - state.main.turnStartedAt) : 0;

    if (!myMeta) {
      const turnUsage = tx?.turnUsage ?? tx?.usage;
      const tokens = totalTokens(turnUsage);
      const rate = cacheRate(turnUsage);
      const model = state.main.model || input.modelName || 'pro';
      const costUsd = estimateUsd(turnUsage, model);
      const recap = {
        at: Date.now(),
        durationMs,
        mainSteps: state.main.stepCount ?? 0,
        agents: (state.agents ?? []).length,
        agentSteps: (state.agents ?? []).reduce((n, a) => n + (a.stepCount ?? 0), 0),
        failed: (state.agents ?? []).filter((a) => a.status === 'failed' || a.status === 'stopped').length,
        tokens,
        cacheRate: rate,
        filesChanged: (state.changes ?? []).length,
        notices: (state.notices ?? []).filter((n) => n.at >= Date.now() - durationMs).length,
      };
      state.reflection = { ...(state.reflection ?? {}), recap };

      const project =
        input.workspacePaths?.[0]
          ? baseName(input.workspacePaths[0])
          : input.cwd
            ? baseName(input.cwd)
            : 'no workspace';
      const fam = modelFamily(model);
      const byHelper = costUsd > 0 ? { Main: costUsd } : {};
      const byModel = costUsd > 0 ? { [fam]: costUsd } : {};
      const helperCount = {};
      for (const a of state.agents ?? []) {
        helperCount[a.type] = (helperCount[a.type] ?? 0) + 1;
      }

      if ((state.main.stepCount ?? 0) > 0 || tokens > 0) {
        appendLogEntry(dataDir, {
          at: Date.now(),
          project,
          prompt: state.main.prompt || clean(input.lastUserInput || ''),
          durationMs,
          mainSteps: recap.mainSteps,
          agents: recap.agents,
          failed: recap.failed,
          files: (state.changes ?? []).map((c) => baseName(c.path)).slice(0, 30),
          tokens,
          costUsd: costUsd > 0 ? costUsd : undefined,
          agentSteps: recap.agentSteps,
          byModel,
          byHelper,
          helperCount,
          cacheRate: rate,
          wasteCount: state.promptStats.wasteCount ?? 0,
          wasteTokens: state.promptStats.wasteTokens ?? 0,
          guarded: state.promptStats.guarded ?? 0,
          ...(state.promptStats.size ? { size: state.promptStats.size } : {}),
        });
      }

      if (cfg.memCache !== false) {
        const taskPrompt = state.main.prompt || clean(input.lastUserInput || '');
        const taskAnswer = tx?.lastPlannerText || clean(input.lastPlannerText || '');
        const changedPaths = (state.changes ?? []).map((c) => c.path).filter(Boolean);
        const readPaths = Object.keys(state.wasteState?.reads ?? {})
          .map((k) => k.split('|')[1])
          .filter(Boolean);
        const cmds = (state.activity ?? [])
          .filter((a) => !a.outcome && a.tool === 'run_command' && a.label)
          .map((a) => String(a.label).replace(/^Cmd:\s*/i, ''))
          .slice(-5);
        if (taskPrompt && ((state.main.stepCount ?? 0) > 0 || taskAnswer.length >= 40)) {
          recordTaskToCache(dataDir, {
            prompt: taskPrompt,
            answer: taskAnswer,
            project: project === 'no workspace' ? '' : project,
            cwd: input.cwd,
            filePaths: [...new Set([...changedPaths, ...readPaths])],
            commands: cmds,
            agents: (state.agents ?? []).map((a) => a.description || a.type),
            model,
            tokens,
            conversationId: convId,
          });
        }
      }

      if (cfg.pings && durationMs >= LONG_TASK_MS) {
        playPing('SENTRY', `Done in ${Math.round(durationMs / 1000)}s: ${state.main.prompt || 'Task finished'}`);
      }
    }

    writeConversationState(dataDir, convId, state);
    return {};
  }

  return {};
}

async function main() {
  const raw = await readStdin();
  if (!raw.trim()) return;
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    return;
  }
  const result = await handleHookEvent(input);
  if (result !== null && result !== undefined) {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(() => {
    // Hooks fail open on unexpected errors so they never break the user's turn.
  });
}
