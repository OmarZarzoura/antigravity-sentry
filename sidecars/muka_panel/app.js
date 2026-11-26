(() => {
  const POLL_MS = 1200;
  const HELM_W = 400;
  const ORBIT_MAX = 16;
  const STUCK_MS = 5 * 60 * 1000;

  const VIEW_ICONS = [
    { view: 'flow', icon: '🧭', label: 'Bridge' },
    { view: 'overwatch', icon: '🛡️', label: 'Overwatch' },
    { view: 'activity', icon: '📜', label: 'Activity' },
    { view: 'steer', icon: '🎯', label: 'Steer' },
    { view: 'notes', icon: '⚠️', label: 'Alerts' },
    { view: 'radius', icon: '📝', label: 'Changes' },
    { view: 'cost', icon: '💲', label: 'Spend' },
    { view: 'timeline', icon: '⏱️', label: 'Timeline' },
    { view: 'cache', icon: '🧊', label: 'Cache' },
    { view: 'reflect', icon: '💡', label: 'Reflect' },
  ];

  const STEER_PRESETS = [
    { key: 'wrap', label: 'Wrap up soon', text: 'Start wrapping up: finish the step in hand, then summarise what is done and what is left.' },
    { key: 'nohelpers', label: 'No more helpers', text: 'Do not start any more subagents for this task; do the rest yourself.' },
    { key: 'explain', label: 'Explain plan', text: 'In your next message, say in two or three lines what you are doing and what comes next, then carry on.' },
    { key: 'smaller', label: 'Smaller steps', text: 'Slow down: make smaller changes and check each one before the next.' },
    { key: 'cheaper', label: 'Keep it cheap', text: 'Keep token use down: avoid expensive model spawns unless clearly needed.' },
  ];

  const H = {
    line: 'var(--m-line, #E3E7EF)',
    track: 'var(--m-track, #EDF0F6)',
    text: 'var(--m-fg, #1F2937)',
    mute: 'var(--m-muted, #6B7280)',
    faint: '#9AA3B2',
    cyan: '#0891B2',
    green: '#16A34A',
    amber: '#D97706',
    violet: '#7C3AED',
    red: '#DC2626',
    pink: '#DB2777',
    blue: '#2563EB',
  };

  const MISSION_PRESETS = [
    { role: 'auto', model: 'auto', label: '🧠 Auto', placeholder: 'Describe any task — SENTRY picks the best Antigravity model...' },
    { role: 'builder', model: 'gemini-4-neon-high', label: '⚡ Neon', placeholder: 'Deploy a Gemini 4 Neon agent for...' },
    { role: 'Explore', model: 'flash_lite', label: '🔍 Scout', placeholder: 'Locate files/symbols for...' },
    { role: 'builder', model: 'flash', label: '🔨 Build', placeholder: 'Implement scoped edit in...' },
    { role: 'reviewer', model: 'flash', label: '👀 Review', placeholder: 'Review recent edits and run tests...' },
    { role: 'checker', model: 'claude-opus-5-5-high', label: '🛡️ Deep Audit', placeholder: 'Security / adversarial verification in...' },
    { role: 'browser', model: 'flash', label: '🌐 Browser', placeholder: 'Inspect or sync web target...' },
  ];

  const state = {
    view: 'flow',
    topo: 'orbit',
    focus: '',
    steerTo: 'main',
    steerDraft: '',
    feedFilter: '',
    rosterFilter: 'all',
    rosterSearch: '',
    cacheSearch: '',
    missionOpen: false,
    missionRole: 'auto',
    missionModel: 'auto',
    missionPrompt: '',
    selectedConv: '',
    selectedFile: '',
    settingsOpen: false,
    uiVersion: '',
    etag: '',
    snap: null,
  };

  const params = new URLSearchParams(location.search);
  const currentConv = () => state.selectedConv || window.sidecar?.conversationId || params.get('conversationId') || '';

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  const clip = (s, n) => (n <= 1 ? (s.length > 0 ? '…' : '') : s.length > n ? `${s.slice(0, n - 1)}…` : s);
  const baseName = (p) => String(p ?? '').split(/[\\/]/).filter(Boolean).pop() ?? String(p ?? '');
  const shortModel = (m) => {
    const s = String(m ?? '').trim().toLowerCase();
    if (!s) return 'unknown';
    if (s.includes('orchestrator-neon') || s === 'neon-orch') return 'neon-orch';
    if (s.includes('neon-xhigh') || s === 'neon-xh') return 'neon-xh';
    if (s.includes('neon-low') || s === 'neon-low') return 'neon-low';
    if (s.includes('neon')) return 'neon';
    if (s.includes('flash-lite') || s === 'flash_lite') return 'flash-lite';
    if (s.includes('3.8-flash')) return s.includes('-low') ? 'flash-3.8L' : 'flash-3.8';
    if (s.includes('flash')) return 'flash';
    if (s.includes('hydrogen-xhigh')) return 'hydro-xh';
    if (s.includes('hydrogen')) return 'hydrogen';
    if (s.includes('orchestrator') || s.includes('argon')) return 'argon';
    if (s.includes('opus-5-5') || s === 'opus' || s.includes('opus')) return 'opus-5.5';
    if (s.includes('sonnet-5-5') || s.includes('sonnet')) return 'sonnet-5.5';
    if (s.includes('gpt-oss') || s.includes('120b')) return 'gpt-120b';
    if (s.includes('haiku')) return 'haiku';
    if (s.includes('pro')) return 'pro';
    return s.replace(/^models\//, '').replace(/^gemini-/, '').replace(/-preview(-.*)?$/, '').replace(/-latest$/, '').slice(0, 10);
  };

  function routeTaskPreview(prompt, role, model) {
    const reqRaw = clean(model || 'auto');
    const req = reqRaw.toLowerCase() === 'neon' ? 'gemini-4-neon-high' : reqRaw;
    if (req && req.toLowerCase() !== 'auto' && req.toLowerCase() !== 'inherit') {
      const cat = (state.snap?.modelCatalog || []).find((m) => m.id === req);
      const sub = cat?.subagentTier || (['flash_lite', 'flash', 'pro'].includes(req) ? req : 'flash');
      return { role: role === 'auto' ? 'builder' : role, swarmModel: req, subagentModel: sub, reason: cat?.bestFor || `Manual pin (${req})` };
    }
    const text = `${clean(role)} ${clean(prompt)}`.toLowerCase();
    const rawRole = role === 'auto' ? '' : clean(role).toLowerCase();
    if (/\bneon\b/.test(text)) {
      let swarmModel = 'gemini-4-neon-high';
      let subagentModel = 'pro';
      if (/\b(xhigh|deep|hard|security|audit|math|shader|architect)\b/.test(text)) {
        swarmModel = 'gemini-4-neon-xhigh';
      } else if (/\b(orchestrat|plan|coordinat|migration)\b/.test(text)) {
        swarmModel = 'gemini-pro-orchestrator-neon';
      } else if (/\b(scout|find|search|explore|low|lite)\b/.test(text)) {
        swarmModel = 'gemini-4-neon-low';
        subagentModel = 'flash_lite';
      } else if (/\b(review|medium|test|verify)\b/.test(text)) {
        swarmModel = 'gemini-4-neon-medium';
        subagentModel = 'flash';
      }
      return { role: rawRole || (subagentModel === 'flash_lite' ? 'Explore' : 'builder'), swarmModel, subagentModel, reason: `Gemini 4 Neon assigned -> ${swarmModel}` };
    }
    const isHydroTask = /\b(algorithm|math|performance|1m|context|compiler|shader|disassembl|decompile|reverse engineer)\b/.test(text);
    const isSecurityTask = rawRole === 'checker' || /\b(security|vulnerab|audit|adversarial|race condition|deadlock|prove|root cause|exploit)\b/.test(text);
    if (isHydroTask || isSecurityTask) {
      return {
        role: rawRole || 'checker',
        swarmModel: isHydroTask ? 'gemini-4-hydrogen-xhigh' : 'claude-opus-5-5-high',
        subagentModel: 'pro',
        reason: isHydroTask ? 'Heavy context/math/shader analysis -> Hydrogen XHigh' : 'Deep reasoning & adversarial check -> Opus 5.5 High',
      };
    }
    if (/\b(orchestrat|migration|multi-module|cross-cutting|roadmap|workflow|re-architect)\b/.test(text)) {
      return { role: rawRole || 'builder', swarmModel: 'gemini-pro-orchestrator-neon', subagentModel: 'pro', reason: 'Cross-module orchestration -> Orchestrator (Neon)' };
    }
    if (/\b(flagship|next-gen|cockpit|overwatch|telemetry)\b/.test(text)) {
      return { role: rawRole || 'builder', swarmModel: 'gemini-4-neon-high', subagentModel: 'pro', reason: 'Next-gen flagship system build -> Gemini 4 Neon High' };
    }
    if (rawRole === 'explore' || rawRole === 'research' || (!/\b(build|edit|write|create|fix|implement)\b/.test(text) && /\b(find|locate|search|grep|list|where|scan|map|inspect|read)\b/.test(text))) {
      return { role: rawRole || 'Explore', swarmModel: 'gemini-3.8-flash-low', subagentModel: 'flash_lite', reason: 'Fast codebase scouting -> 3.8 Flash Low / flash_lite' };
    }
    if (rawRole === 'browser' || /\b(browser|linkedin|instagram|web|page|url|login|click|scrape|webview)\b/.test(text)) {
      return { role: 'browser', swarmModel: 'gemini-3.8-flash-medium', subagentModel: 'flash', reason: 'Live browser automation -> 3.8 Flash Medium' };
    }
    if (rawRole === 'reviewer' || /\b(review|diff|verify|test|lint|regression|coverage)\b/.test(text)) {
      return { role: 'reviewer', swarmModel: 'claude-sonnet-5-5-medium', subagentModel: 'flash', reason: 'Diff & test verification -> Sonnet 5.5 Medium' };
    }
    if (/\b(bulk|seed|mock|csv|json|convert|boilerplate|fixture|schema)\b/.test(text)) {
      return { role: rawRole || 'builder', swarmModel: 'gpt-oss-120b-medium', subagentModel: 'flash', reason: 'Structured data / bulk generation -> GPT-OSS 120B' };
    }
    if (/\b(backend|api|database|hook|sidecar|protocol|state|architecture|auth|server)\b/.test(text) || clean(prompt).split(/\s+/).filter(Boolean).length > 30) {
      return { role: rawRole || 'builder', swarmModel: 'claude-sonnet-5-5-high', subagentModel: 'flash', reason: 'Complex engineering -> Sonnet 5.5 High' };
    }
    return { role: rawRole || 'builder', swarmModel: 'gemini-3.8-flash-high', subagentModel: 'flash', reason: 'Fast scoped code & UI edit -> 3.8 Flash High' };
  }
  const kTokens = (n) => (n === undefined || n === null ? '?' : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
  const usd = (n) => (n === undefined || n === null ? '$?' : n > 0 && n < 0.01 ? '<$0.01' : `$${Number(n).toFixed(2)}`);
  const two = (n) => String(n).padStart(2, '0');
  const duration = (ms) => {
    const s = Math.max(0, Math.round((ms || 0) / 1000));
    return s >= 60 ? `${Math.floor(s / 60)}m${s % 60}s` : `${s}s`;
  };
  const mmss = (ms) => {
    const s = Math.max(0, Math.round((ms || 0) / 1000));
    return `${two(Math.floor(s / 60))}:${two(s % 60)}`;
  };
  const clock = (t) => {
    const d = new Date(t);
    return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
  };

  function syncScheme() {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #ffffff)';
    document.documentElement.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    const nums = (c.match(/[\d.]+/g) || []).map(Number);
    if (nums.length >= 3) {
      const scale = c.startsWith('color(') ? 1 : 255;
      const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      document.documentElement.dataset.theme = lum < 0.5 ? 'dark' : 'light';
    }
  }
  syncScheme();
  new MutationObserver(syncScheme).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });

  async function apiGet(path) {
    const f = window.sidecar?.fetch ? window.sidecar.fetch.bind(window.sidecar) : fetch;
    const res = await f(path, { method: 'GET' });
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return res.json();
  }

  async function apiPost(path, body) {
    const f = window.sidecar?.fetch ? window.sidecar.fetch.bind(window.sidecar) : fetch;
    const res = await f(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return res.json();
  }

  function showToast(msg) {
    const prev = document.querySelector('.toast');
    if (prev) prev.remove();
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2600);
  }

  function agentIcon(type) {
    const t = String(type ?? '').toLowerCase();
    if (t === 'main') return '🧠';
    if (t.includes('explore') || t.includes('research')) return '🔍';
    if (t.includes('builder')) return '🔨';
    if (t.includes('checker')) return '✓';
    if (t.includes('reviewer')) return '👀';
    if (t.includes('plan')) return '🗺';
    if (t.includes('browser') || t.includes('web')) return '🌐';
    return '🤖';
  }

  function feedHue(key) {
    if (key === 'Main') return H.text;
    const hues = [H.cyan, H.violet, H.green, H.amber, H.pink, H.blue];
    let n = 0;
    for (const ch of String(key ?? '')) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
    return hues[n % hues.length];
  }

  function helmHue(s) {
    return s === 'stuck' ? H.red : s === 'running' ? H.cyan : s === 'done' ? H.green : s === 'stopped' ? H.amber : H.red;
  }

  function modelStarHue(m) {
    const s = shortModel(m).toLowerCase();
    if (s.includes('neon') || s.includes('hydro')) return H.pink;
    if (s.includes('pro') || s.includes('opus') || s.includes('argon') || s.includes('fable')) return H.amber;
    if (s.includes('sonnet')) return H.violet;
    if (s.includes('lite') || s.includes('haiku') || s.includes('gpt')) return H.green;
    return H.cyan;
  }

  function cacheRateOf(u) {
    if (!u) return undefined;
    const tot = (u.input || 0) + (u.cacheRead || 0);
    return tot > 0 ? Math.round(((u.cacheRead || 0) / tot) * 100) : undefined;
  }

  function totalTokOf(u) {
    return u ? (u.input || 0) + (u.output || 0) + (u.cacheRead || 0) : 0;
  }

  function budgetState(info, fallback) {
    const budget = info.promptBudget ?? fallback;
    if (!budget || info.costUsd === undefined) return undefined;
    const spent = Math.max(0, info.costUsd - (info.promptCostStart || 0));
    return { budget, spent, pct: spent / budget };
  }

  function treeRows(list) {
    const ids = new Set(list.map((a) => a.id));
    const parentOf = new Map();
    for (const a of list) {
      parentOf.set(a.id, a.parentId && a.parentId !== a.id && ids.has(a.parentId) ? a.parentId : undefined);
    }
    const children = new Map();
    for (const a of list) {
      const p = parentOf.get(a.id);
      children.set(p, [...(children.get(p) ?? []), a]);
    }
    const rows = [];
    const seen = new Set();
    const walk = (parent, depth) => {
      for (const a of children.get(parent) ?? []) {
        if (seen.has(a.id)) continue;
        seen.add(a.id);
        rows.push({ agent: a, depth: Math.min(depth, 5) });
        walk(a.id, depth + 1);
      }
    };
    walk(undefined, 0);
    return rows;
  }

  function treeParents(rows) {
    const last = [];
    return rows.map((r, i) => {
      last[r.depth] = i;
      last.length = r.depth + 1;
      return r.depth === 0 ? undefined : last[r.depth - 1];
    });
  }

  function stuckList(list, now) {
    return list
      .filter((a) => a.status === 'running')
      .map((a) => {
        const step = a.steps?.[a.steps.length - 1];
        const since = step?.at ?? a.startedAt;
        return { agent: a, step: step ?? { label: 'starting', at: since }, ms: now - since };
      })
      .filter((x) => x.ms > STUCK_MS);
  }

  function nowLine(info, list, now) {
    const stuck = stuckList(list, now);
    if (stuck.length > 0) {
      const s = stuck[0];
      return { text: `⚠ ${agentIcon(s.agent.type)} ${s.agent.type} on "${s.step.label}" for ${duration(s.ms)}`, isStuck: true, isIdle: false };
    }
    const running = list.filter((a) => a.status === 'running');
    const latest = running
      .map((a) => ({ a, step: a.steps?.[a.steps.length - 1] }))
      .sort((x, y) => (y.step?.at ?? y.a.startedAt) - (x.step?.at ?? x.a.startedAt))[0];
    if (latest) {
      const since = latest.step?.at ?? latest.a.startedAt;
      const more = running.length > 1 ? ` · +${running.length - 1} active` : '';
      return { text: `▶ ${agentIcon(latest.a.type)} ${latest.a.type}: ${latest.step?.label || 'running'} · ${duration(now - since)}${more}`, isStuck: false, isIdle: false };
    }
    if (info.isWorking) {
      const since = info.current?.at ?? info.turnStartedAt ?? now;
      return { text: `▶ 🧠 Main: ${info.current?.label || 'thinking'} · ${duration(now - since)}`, isStuck: false, isIdle: false };
    }
    return { text: '● Idle · waiting for you', isStuck: false, isIdle: true };
  }

  // ---------- SVG Builders ----------
  const HUES = [H.cyan, H.green, H.amber, H.violet, H.red, H.pink, H.blue, H.faint];
  const hid = (hue) => String(hue).replace(/[^a-z0-9]/gi, '').toLowerCase();
  const grad = (kind, hue) => (HUES.includes(hue) ? `url(#${kind}-${hid(hue)})` : hue);

  const SVG_DEFS =
    '<defs>' +
    `<linearGradient id="brand" x1="0" x2="1"><stop offset="0" stop-color="${H.cyan}"/><stop offset=".6" stop-color="${H.violet}"/><stop offset="1" stop-color="${H.pink}"/></linearGradient>` +
    `<radialGradient id="core" cx=".38" cy=".32" r=".75"><stop offset="0" stop-color="#FFFFFF"/><stop offset=".55" stop-color="#E3F7FB"/><stop offset="1" stop-color="#BCE9F3"/></radialGradient>` +
    `<radialGradient id="aura" r=".5"><stop offset="0" stop-color="${H.cyan}" stop-opacity=".28"/><stop offset="1" stop-color="${H.cyan}" stop-opacity="0"/></radialGradient>` +
    `<linearGradient id="shine" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".75"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>` +
    `<linearGradient id="spark" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${H.violet}" stop-opacity=".32"/><stop offset="1" stop-color="${H.cyan}" stop-opacity="0"/></linearGradient>` +
    `<pattern id="dots" width="16" height="16" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r=".9" fill="${H.faint}" opacity=".35"/></pattern>` +
    HUES.map(
      (h) =>
        `<radialGradient id="n-${hid(h)}" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#fff" stop-opacity=".95"/><stop offset=".4" stop-color="${h}" stop-opacity=".8"/><stop offset="1" stop-color="${h}"/></radialGradient>` +
        `<linearGradient id="a-${hid(h)}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${h}" stop-opacity=".45"/><stop offset="1" stop-color="${h}"/></linearGradient>` +
        `<linearGradient id="b-${hid(h)}" x1="0" x2="1"><stop offset="0" stop-color="${h}" stop-opacity=".55"/><stop offset="1" stop-color="${h}"/></linearGradient>` +
        `<linearGradient id="t-${hid(h)}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${h}" stop-opacity=".16"/><stop offset="1" stop-color="${h}" stop-opacity=".03"/></linearGradient>`,
    ).join('') +
    '</defs>';

  const BASE_CSS =
    `.ht{font:500 13.5px system-ui,sans-serif;fill:${H.text}}` +
    `.hn{font:600 14.5px system-ui,sans-serif;fill:${H.text}}` +
    `.hs{font:12.5px system-ui,sans-serif;fill:${H.mute}}` +
    `.hl{font:600 10.5px system-ui,sans-serif;fill:${H.mute};letter-spacing:1.5px}` +
    `.hb{font:900 17px system-ui,sans-serif;fill:url(#brand);letter-spacing:6px}` +
    `.chip{font:700 10.5px system-ui,sans-serif}` +
    `.travel,.shine{opacity:0}` +
    `.node,.gauge,.tile,.row{transition:opacity .2s,scale .25s ease;cursor:pointer}` +
    `.node,.gauge,.tile{transform-box:fill-box;transform-origin:center}` +
    `.node:hover{scale:1.1}.gauge:hover{scale:1.08}.tile:hover{scale:1.03}`;

  const LOOPS = [
    ['pulse', 'mk-pulse', 1.6, 'ease-in-out infinite'],
    ['pulse-fast', 'mk-pulse', 0.7, 'ease-in-out infinite'],
    ['flow', 'mk-flow', 0.9, 'linear infinite'],
    ['spin', 'mk-spin', 80, 'linear infinite'],
    ['spin-back', 'mk-spin', 120, 'linear infinite reverse'],
    ['comet', 'mk-spin', 6, 'linear infinite'],
    ['orbit-fast', 'mk-spin', 3.5, 'linear infinite'],
    ['ping', 'mk-ping', 2, 'ease-out infinite'],
    ['breathe', 'mk-breathe', 2.4, 'ease-in-out infinite'],
    ['halo', 'mk-halo', 2.6, 'ease-in-out infinite'],
    ['travel', 'mk-travel', 1.9, 'ease-in-out infinite'],
    ['twinkle', 'mk-twinkle', 3.4, 'ease-in-out infinite'],
    ['shine', 'mk-shine', 2.8, 'ease-in-out infinite'],
    ['bob', 'mk-bob', 4, 'ease-in-out infinite'],
  ];

  function motionCss(now) {
    return (
      '@media (prefers-reduced-motion:no-preference){' +
      '@keyframes mk-pulse{50%{opacity:.35}}' +
      '@keyframes mk-flow{to{stroke-dashoffset:-18}}' +
      '@keyframes mk-spin{to{rotate:360deg}}' +
      '@keyframes mk-ping{from{scale:1;opacity:.55}to{scale:2.4;opacity:0}}' +
      '@keyframes mk-breathe{50%{scale:1.07}}' +
      '@keyframes mk-halo{50%{opacity:.9;scale:1.18}}' +
      '@keyframes mk-travel{0%{opacity:0;translate:0 0}15%,80%{opacity:1}100%{opacity:0;translate:var(--dx) var(--dy)}}' +
      '@keyframes mk-twinkle{50%{opacity:.12}}' +
      '@keyframes mk-shine{from{translate:0 0}to{translate:var(--w) 0}}' +
      '@keyframes mk-bob{50%{translate:0 -3px}}' +
      '.spin,.spin-back,.comet,.orbit-fast{transform-box:view-box}' +
      '.ping,.breathe,.halo{transform-box:fill-box;transform-origin:center}' +
      '.halo{opacity:.5}.shine,.travel{opacity:1}' +
      LOOPS.map(([c, kf, sec, rest]) => {
        const phase = ((now / 1000) % sec).toFixed(2);
        return `.${c}{animation:${kf} ${sec}s ${rest};animation-delay:calc(var(--s,0s) - ${phase}s)}`;
      }).join('') +
      '}'
    );
  }

  let clipId = 0;
  function shinyBar(x, y, w, h, fill, extra = '') {
    const id = `c${++clipId}`;
    return (
      `<clipPath id="${id}"><rect x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${h}" rx="${h / 2}"/></clipPath>` +
      `<rect style="${extra}" x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${h}" rx="${h / 2}" fill="${fill}"/>` +
      (w > 24 ? `<g clip-path="url(#${id})"><rect class="shine" style="--w:${(w + 40).toFixed(0)}px" x="${(x - 40).toFixed(1)}" y="${y}" width="40" height="${h}" fill="url(#shine)"/></g>` : '')
    );
  }

  function svgCard(W, Hh, body, stroke, live, motionOn, now) {
    const isStuck = stroke === H.red;
    const top =
      live || isStuck
        ? `<rect x="20" y="3" width="${W - 40}" height="3" rx="1.5" fill="${isStuck ? H.red : 'url(#brand)'}" opacity="${isStuck ? 0.85 : 0.35}" class="${isStuck ? 'pulse' : ''}"/>` +
          (isStuck
            ? ''
            : `<clipPath id="topc"><rect x="20" y="3" width="${W - 40}" height="3" rx="1.5"/></clipPath><g clip-path="url(#topc)"><rect class="shine" style="--w:${W}px;animation-duration:2.2s" x="0" y="3" width="70" height="3" fill="url(#brand)"/></g>`)
        : '';
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${Hh}"><style>${BASE_CSS}${motionOn ? motionCss(now) : ''}</style>${SVG_DEFS}${top}${body}</svg>`;
  }

  function stripBody(snap, now) {
    const W = HELM_W;
    const info = snap.main || {};
    const list = snap.agents || [];
    const nl = nowLine(info, list, now);
    const b = budgetState(info, snap.config?.budget);
    const p = snap.plan;
    const parts = [];
    let y = 24;
    parts.push(`<text x="20" y="${y}" class="hb" style="letter-spacing:4.5px">SENTRY</text>`);
    parts.push(
      `<clipPath id="wm"><text x="20" y="${y}" class="hb" style="letter-spacing:4.5px">SENTRY</text></clipPath>` +
        `<g clip-path="url(#wm)"><rect class="shine" style="--w:130px;animation-duration:3.4s" x="0" y="${y - 18}" width="38" height="22" fill="url(#shine)"/></g>`,
    );
    const live = info.isWorking === true || list.some((a) => a.status === 'running');
    const badgeHue = nl.isStuck ? H.red : live ? H.green : H.faint;
    parts.push(
      `<g transform="translate(132 ${y - 13})"><rect width="${live ? 50 : 46}" height="18" rx="9" fill="${badgeHue}" fill-opacity=".12" stroke="${badgeHue}" stroke-opacity=".4"/>` +
        `<circle class="${live ? 'pulse' : ''}" cx="10" cy="9" r="3.5" fill="${badgeHue}"/>` +
        `${live ? `<circle class="ping" cx="10" cy="9" r="3.5" fill="none" stroke="${badgeHue}"/>` : ''}` +
        `<text x="18" y="13" class="chip" style="fill:${badgeHue}">${nl.isStuck ? 'STUCK' : live ? 'LIVE' : 'IDLE'}</text></g>`,
    );
    const sc = snap.sentryScore;
    if (sc) {
      parts.push(
        `<g transform="translate(${live ? 186 : 182} ${y - 13})"><rect width="46" height="18" rx="9" fill="${H.violet}" fill-opacity=".14" stroke="${H.violet}" stroke-opacity=".45"/>` +
          `<text x="23" y="13" class="chip" text-anchor="middle" style="fill:${H.violet}">${esc(`${sc.grade} ${sc.overall}`)}</text></g>`,
      );
    }
    const clockText = info.turnStartedAt !== undefined ? `T+ ${mmss((live ? now : info.turnEndedAt ?? now) - info.turnStartedAt)}` : 'T+ --:--';
    const moneyText = b ? `${usd(b.spent)} / ${usd(b.budget)}` : info.costUsd !== undefined ? usd(info.costUsd) : '';
    const moneyHue = b && b.pct >= 1 ? H.red : b && b.pct >= 0.7 ? H.amber : H.mute;
    parts.push(`<text x="${W - 20}" y="${y}" class="hs" text-anchor="end" style="fill:${moneyHue}">${esc(`${clockText}${moneyText ? ` · ${moneyText}` : ''}`)}</text>`);
    if (b) {
      const w = W - 40;
      const hue = b.pct >= 1 ? H.red : b.pct >= 0.7 ? H.amber : H.green;
      parts.push(`<rect x="20" y="${y + 7}" width="${w}" height="3" rx="1.5" fill="${H.track}"/>`);
      parts.push(shinyBar(20, y + 7, Math.max(3, w * Math.min(1, b.pct)), 3, grad('b', hue)));
    }
    y += 25;
    const where = p ? `${p.done}/${p.total}${p.done === p.total ? ' ✓' : ''}` : '';
    parts.push(`<text x="20" y="${y}" class="hn" style="font-size:13.5px;fill:${nl.isStuck ? H.red : nl.isIdle ? H.mute : H.text}">${esc(clip(nl.text, where ? 38 : 44))}</text>`);
    if (where) parts.push(`<text x="${W - 20}" y="${y}" class="hs" text-anchor="end" style="font-weight:700;fill:${H.violet}">${esc(where)}</text>`);
    y += 10;
    const items = (info.plan ?? []).slice(0, 12);
    const n = Math.max(1, items.length);
    const gap = 5;
    const segW = (W - 40 - gap * (n - 1)) / n;
    if (items.length > 0) {
      items.forEach((it, i) => {
        const sx = 20 + i * (segW + gap);
        const tip = `<title>${esc(`${i + 1}. ${it.content} (${it.status})`)}</title>`;
        if (it.status === 'in_progress') {
          parts.push(`<rect x="${sx.toFixed(1)}" y="${y - 2}" width="${segW.toFixed(1)}" height="11" rx="5.5" fill="${H.violet}" fill-opacity=".18" class="pulse"/>`);
          parts.push(`<g>${tip}${shinyBar(sx, y, segW, 7, grad('b', H.violet))}</g>`);
        } else {
          const fill = it.status === 'completed' ? grad('b', H.cyan) : H.track;
          parts.push(`<rect x="${sx.toFixed(1)}" y="${y}" width="${segW.toFixed(1)}" height="7" rx="3.5" fill="${fill}">${tip}</rect>`);
        }
      });
    } else {
      parts.push(`<rect x="20" y="${y}" width="${W - 40}" height="7" rx="3.5" fill="${H.track}"/>`);
    }
    y += 7;
    return { parts: parts.join(''), height: y + 10, isStuck: nl.isStuck, live };
  }

  function ringGauge(gx, gy, r, value, label, hue) {
    const len = 2 * Math.PI * r;
    const sw = Math.max(4.5, Math.round(r / 4.5));
    let out = `<g class="gauge"><title>${esc(`${label}: ${value === undefined ? 'no reading yet' : `${Math.round(value)}%`}`)}</title>`;
    out += `<circle cx="${gx}" cy="${gy}" r="${r + sw}" fill="${hue}" fill-opacity=".06"/>`;
    out += `<circle cx="${gx}" cy="${gy}" r="${r}" fill="none" stroke="${H.track}" stroke-width="${sw}"/>`;
    if (value !== undefined && value > 0) {
      const v = Math.min(100, value);
      const arc = ((len * v) / 100).toFixed(1);
      out += `<circle cx="${gx}" cy="${gy}" r="${r}" fill="none" stroke="${grad('a', hue)}" stroke-width="${sw}" stroke-linecap="round" stroke-dasharray="${arc} ${len.toFixed(1)}" transform="rotate(-90 ${gx} ${gy})"/>`;
      const t = -Math.PI / 2 + (2 * Math.PI * v) / 100;
      out += `<circle cx="${(gx + r * Math.cos(t)).toFixed(1)}" cy="${(gy + r * Math.sin(t)).toFixed(1)}" r="${(sw / 2 + 1).toFixed(1)}" fill="#FFFFFF" stroke="${hue}" stroke-width="2"/>`;
    }
    out += `<text x="${gx}" y="${gy + 5}" class="hn" text-anchor="middle" style="font-weight:800;font-size:${r >= 30 ? 16 : 12.5}px;fill:${value === undefined ? H.faint : hue}">${value === undefined ? '–' : `${Math.round(value)}%`}</text>`;
    out += `<text x="${gx}" y="${gy + r + sw + 13}" class="hl" text-anchor="middle">${esc(label)}</text></g>`;
    return out;
  }

  function starMapBody(snap, top, now) {
    const W = HELM_W;
    const info = snap.main || {};
    const list = (snap.agents || []).slice(0, 12);
    const stuck = new Set(stuckList(list, now).map((s) => s.agent.id));
    const b = budgetState(info, snap.config?.budget);
    const bPct = b ? Math.min(100, Math.round(b.pct * 100)) : undefined;
    const rate = cacheRateOf(info.usage);
    const sc = snap.sentryScore;

    const parts = [];
    // Top telemetry HUD pill bar (strictly clipped + concise so text never overflows)
    const pills = [
      { label: sc ? `SENTRY ${sc.grade}·${sc.overall}` : 'SENTRY', title: `SENTRY Score ${sc?.overall ?? '--'}`, hue: H.green },
      { label: `★ ${clip(shortModel(info.model).toUpperCase(), 9)}`, title: `Main: ${info.model || 'unknown'}`, hue: modelStarHue(info.model) },
      { label: `CTX ${info.ctxPercent ?? 0}%`, title: `Context usage ${info.ctxPercent ?? 0}%`, hue: (info.ctxPercent ?? 0) >= 80 ? H.amber : H.cyan },
      { label: bPct !== undefined ? `BUD ${bPct}%` : `CACHE ${rate ?? 0}%`, title: bPct !== undefined ? `Budget ${bPct}%` : `Cache hit rate ${rate ?? 0}%`, hue: bPct >= 90 ? H.red : H.violet },
    ];
    const pillW = (W - 24 - 18) / 4;
    pills.forEach((p, idx) => {
      const px = 12 + idx * (pillW + 6);
      const cid = `hpill-${idx}`;
      parts.push(
        `<g><title>${esc(p.title)}</title>` +
          `<clipPath id="${cid}"><rect x="${(px + 3).toFixed(1)}" y="${top + 4}" width="${(pillW - 6).toFixed(1)}" height="18" rx="7"/></clipPath>` +
          `<rect x="${px.toFixed(1)}" y="${top + 4}" width="${pillW.toFixed(1)}" height="18" rx="9" fill="${p.hue}" fill-opacity=".11" stroke="${p.hue}" stroke-opacity=".35"/>` +
          `<text clip-path="url(#${cid})" x="${(px + pillW / 2).toFixed(1)}" y="${top + 16}" class="chip" text-anchor="middle" style="font-size:8.5px;fill:${p.hue}">${esc(p.label)}</text></g>`,
      );
    });

    const fieldTop = top + 28;
    const perSide = Math.max(1, Math.ceil(list.length / 2));
    const rowStep = 50;
    const fieldH = Math.max(198, perSide * rowStep + 42);
    const cx = W / 2;
    const cy = fieldTop + fieldH / 2 - 4;
    const origin = `transform-origin:${cx}px ${cy}px`;

    // Celestial starfield frame & RA/DEC coordinate grid
    parts.push(
      `<rect x="12" y="${fieldTop}" width="${W - 24}" height="${fieldH}" rx="12" fill="${H.track}" fill-opacity=".42" stroke="${H.line}"/>` +
        `<circle cx="${cx}" cy="${cy}" r="${Math.min(148, fieldH * 0.45).toFixed(1)}" fill="url(#aura)" opacity=".85"/>` +
        `<rect x="12" y="${fieldTop}" width="${W - 24}" height="${fieldH}" rx="12" fill="url(#dots)" opacity=".55"/>` +
        `<line x1="20" y1="${cy}" x2="${W - 20}" y2="${cy}" stroke="${H.line}" stroke-dasharray="2 5" opacity=".7"/>` +
        `<line x1="${cx}" y1="${fieldTop + 8}" x2="${cx}" y2="${fieldTop + fieldH - 8}" stroke="${H.line}" stroke-dasharray="2 5" opacity=".7"/>`,
    );

    // Background twinkling starfield
    for (let k = 0; k < 26; k++) {
      const a = k * 2.39996;
      const rx = 38 + ((k * 43) % 156);
      const ry = 22 + ((k * 29) % Math.max(40, Math.floor(fieldH * 0.42)));
      const sx = cx + rx * Math.cos(a);
      const sy = cy + ry * Math.sin(a);
      if (sx > 22 && sx < W - 22 && sy > fieldTop + 10 && sy < fieldTop + fieldH - 18) {
        parts.push(
          `<circle class="twinkle" style="--s:${(k * 0.19).toFixed(2)}s" cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="${k % 4 === 0 ? 1.4 : 0.9}" fill="${k % 3 === 0 ? H.cyan : k % 2 ? H.violet : H.amber}" opacity=".65"/>`,
        );
      }
    }

    // Dual counter-rotating celestial orbits around MAIN
    parts.push(`<g class="comet" style="animation-duration:10s;${origin}"><path d="M${cx} ${cy} L${cx + 58} ${cy - 18} A60 60 0 0 1 ${cx + 58} ${cy + 18} Z" fill="${H.cyan}" fill-opacity=".06"/></g>`);
    parts.push(`<circle class="spin" style="${origin}" cx="${cx}" cy="${cy}" r="36" fill="none" stroke="${H.cyan}" stroke-opacity=".28" stroke-width="1" stroke-dasharray="2 5"/>`);
    parts.push(`<circle class="spin-back" style="${origin}" cx="${cx}" cy="${cy}" r="54" fill="none" stroke="${H.violet}" stroke-opacity=".22" stroke-width="1" stroke-dasharray="2 6"/>`);

    // Compute balanced Left & Right Constellation Arcs so role, model & doing never collide
    const placed = list.map((a, idx) => {
      const isRight = idx % 2 === 1;
      const sideIdx = Math.floor(idx / 2);
      const sideCount = Math.ceil((list.length - (isRight ? 1 : 0)) / 2);
      const startY = cy - ((Math.max(1, sideCount) - 1) * rowStep) / 2;
      const sy = startY + sideIdx * rowStep;
      const stagger = sideIdx % 2 === 1 ? 10 : -4;
      const sx = isRight ? 256 + stagger : 144 - stagger;
      return { a, sx, sy, isRight };
    });
    const posMap = new Map(placed.map((p) => [p.a.id, p]));

    // Constellation hyperlanes connecting MAIN (or parent star) -> each agent star
    placed.forEach(({ a, sx, sy, isRight }) => {
      const parent = a.parentId && posMap.get(a.parentId);
      const fx = parent ? parent.sx : cx;
      const fy = parent ? parent.sy : cy;
      const live = a.status === 'running';
      const hue = stuck.has(a.id) ? H.red : helmHue(a.status);
      const bendY = fy + (sy - fy) * 0.25;
      const mx = (fx + sx) / 2;
      const pathD = `M${fx.toFixed(1)} ${fy.toFixed(1)} Q${mx.toFixed(1)} ${bendY.toFixed(1)} ${sx.toFixed(1)} ${sy.toFixed(1)}`;
      parts.push(`<path class="${live ? 'flow' : ''}" d="${pathD}" fill="none" stroke="${hue}" stroke-opacity="${live ? 0.92 : 0.48}" stroke-width="${live ? 2 : 1.3}"${live ? ' stroke-dasharray="5 4"' : ' stroke-dasharray="2 3"'}/>`);
      if (live) {
        parts.push(
          `<circle class="travel" style="--dx:${(sx - fx).toFixed(1)}px;--dy:${(sy - fy).toFixed(1)}px" cx="${fx.toFixed(1)}" cy="${fy.toFixed(1)}" r="2.6" fill="${hue}"/>`,
        );
      }
      if (!parent && !isRight && Math.abs(sy - cy) < 12) {
        parts.push(`<circle cx="${((fx + sx) / 2).toFixed(1)}" cy="${((fy + sy) / 2).toFixed(1)}" r="1.4" fill="${hue}" opacity=".55"/>`);
      }
    });

    // Central MAIN Protostar
    parts.push(`<circle class="${info.isWorking ? 'halo' : ''}" cx="${cx}" cy="${cy}" r="42" fill="url(#aura)"/>`);
    if (info.isWorking) {
      parts.push(`<circle class="orbit-fast" style="${origin}" cx="${cx}" cy="${cy}" r="28" fill="none" stroke="url(#brand)" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="24 140"/>`);
      parts.push(`<circle class="ping" cx="${cx}" cy="${cy}" r="22" fill="none" stroke="${H.cyan}" stroke-width="1.4"/>`);
    }
    const mainDoing = info.current?.label || (info.isWorking ? 'orchestrating fleet' : 'coordinating');
    parts.push(
      `<g class="node" data-agent="main"><title>${esc(`Main · ${shortModel(info.model)} · ${mainDoing}`)}</title>` +
        `<circle class="${info.isWorking ? 'breathe' : ''}" cx="${cx}" cy="${cy}" r="22" fill="url(#core)" stroke="${H.cyan}" stroke-width="2"/>` +
        `<text x="${cx}" y="${cy}" text-anchor="middle" style="font-weight:900;font-size:10.5px;fill:url(#brand);letter-spacing:1px">MAIN</text>` +
        `<text x="${cx}" y="${cy + 11}" class="hs" text-anchor="middle" style="font-size:8px">${esc(clip(shortModel(info.model), 10))}</text></g>`,
    );

    // Individual Agent Stars + Model Badge + What It Is Doing
    placed.forEach(({ a, sx, sy, isRight }, idx) => {
      const isStuck = stuck.has(a.id);
      const statusHue = isStuck ? H.red : helmHue(a.status);
      const modelHue = modelStarHue(a.model);
      const live = a.status === 'running';
      const starR = live ? 9.5 : 8;
      const roleTitle = clip(a.description || a.type, 16);
      const modelTag = `★ ${shortModel(a.model).toUpperCase()} · ${a.stepCount ?? 0}st`;
      const doingText = clip(a.doing || a.steps?.[a.steps.length - 1]?.label || a.status, 20);
      const doingLine = `${live ? '▸ ' : a.status === 'stopped' ? '⏸ ' : '✓ '}${doingText}`;
      const lx = sx + (isRight ? 14 : -14);
      const anchor = isRight ? 'start' : 'end';

      const sp = starR + 5;
      const spike =
        `M${sx} ${(sy - sp).toFixed(1)} L${(sx + 2.1).toFixed(1)} ${(sy - 2.1).toFixed(1)} ` +
        `L${(sx + sp).toFixed(1)} ${sy} L${(sx + 2.1).toFixed(1)} ${(sy + 2.1).toFixed(1)} ` +
        `L${sx} ${(sy + sp).toFixed(1)} L${(sx - 2.1).toFixed(1)} ${(sy + 2.1).toFixed(1)} ` +
        `L${(sx - sp).toFixed(1)} ${sy} L${(sx - 2.1).toFixed(1)} ${(sy - 2.1).toFixed(1)} Z`;

      const moons = (a.filesTouched || []).slice(0, 3).map((_, mi) => {
        const ma = -0.9 + mi * 1.1;
        const mr = starR + 7;
        return `<circle cx="${(sx + mr * Math.cos(ma)).toFixed(1)}" cy="${(sy + mr * Math.sin(ma)).toFixed(1)}" r="1.7" fill="${modelHue}" opacity=".85"/>`;
      }).join('');

      parts.push(
        `<g class="node" data-agent="${esc(a.id)}">` +
          `<title>${esc(`${roleTitle} | Model: ${a.rawModel || a.model} | Status: ${a.status} | Doing: ${doingText}`)}</title>` +
          `<g class="bob" style="--s:${(-idx * 0.65).toFixed(1)}s">` +
          `<circle cx="${sx}" cy="${sy}" r="${starR + 6}" fill="${modelHue}" fill-opacity="${live ? 0.18 : 0.08}"/>` +
          (live ? `<circle class="ping" cx="${sx}" cy="${sy}" r="${starR}" fill="none" stroke="${statusHue}" stroke-width="1.5"/>` : '') +
          `<path d="${spike}" fill="${modelHue}" fill-opacity=".38"/>` +
          `<circle cx="${sx}" cy="${sy}" r="${starR}" fill="${a.status === 'stopped' ? '#fff' : grad('n', statusHue)}" stroke="${modelHue}" stroke-width="1.8"/>` +
          moons +
          `<text x="${sx}" y="${(sy + 3.4).toFixed(1)}" text-anchor="middle" style="font-size:8.5px">${agentIcon(a.type)}</text>` +
          `<text x="${lx}" y="${(sy - 8).toFixed(1)}" class="ht" text-anchor="${anchor}" style="font-size:10.5px;font-weight:700">${esc(roleTitle)}</text>` +
          `<text x="${lx}" y="${(sy + 3).toFixed(1)}" class="chip" text-anchor="${anchor}" style="font-size:9px;fill:${modelHue}">${esc(modelTag)}</text>` +
          `<text x="${lx}" y="${(sy + 14).toFixed(1)}" class="hs" text-anchor="${anchor}" style="font-size:9px;fill:${live ? statusHue : H.mute}">${esc(doingLine)}</text>` +
          `</g></g>`,
      );
    });

    if (placed.length === 0) {
      parts.push(`<text x="${cx}" y="${cy + 46}" class="hs" text-anchor="middle" style="font-size:11px">Deep space clear · deploy a helper to light a star</text>`);
    }

    const legY = fieldTop + fieldH - 8;
    parts.push(`<text x="22" y="${legY}" class="hl" style="font-size:8.5px">✦ GALACTIC STAR MAP · ★ MODEL TIER · ▸ DOING</text>`);
    parts.push(`<text x="${W - 22}" y="${legY}" class="hs" text-anchor="end" style="font-size:8.5px">click any star for dossier</text>`);

    return { parts: parts.join(''), height: 28 + fieldH + 6 };
  }

  function dagBody(snap, top, now) {
    const W = HELM_W;
    const list = (snap.agents || []).slice(0, 10);
    const rowH = 26;
    const bodyH = Math.max(150, list.length * rowH + 28);
    const cy = top + bodyH / 2;
    const mx = 46;
    const hubX = 162;
    const agX = 250;
    const groups = [
      { id: 'browser', label: '🌐 Web / Browser', y: top + bodyH * 0.25, hue: H.cyan },
      { id: 'build', label: '🔨 Builders', y: top + bodyH * 0.5, hue: H.violet },
      { id: 'verify', label: '👀 Review / QA', y: top + bodyH * 0.75, hue: H.green },
    ];
    const groupOf = (a) => {
      const t = String(a.type || '').toLowerCase();
      if (t.includes('browser') || t.includes('web')) return groups[0];
      if (t.includes('review') || t.includes('check') || t.includes('explore') || t.includes('research')) return groups[2];
      return groups[1];
    };
    const parts = [`<rect x="14" y="${top + 4}" width="${W - 28}" height="${bodyH - 8}" rx="10" fill="url(#dots)" opacity=".45"/>`];
    for (const g of groups) {
      const d = `M${mx + 22} ${cy} C${(mx + hubX) / 2} ${cy} ${(mx + hubX) / 2} ${g.y} ${hubX - 42} ${g.y}`;
      parts.push(`<path class="flow" d="${d}" fill="none" stroke="${g.hue}" stroke-opacity=".5" stroke-width="1.8" stroke-dasharray="4 4"/>`);
      parts.push(`<rect x="${hubX - 42}" y="${g.y - 12}" width="84" height="24" rx="12" fill="${g.hue}" fill-opacity=".12" stroke="${g.hue}" stroke-opacity=".5"/>`);
      parts.push(`<text x="${hubX}" y="${g.y + 4}" class="chip" text-anchor="middle" style="fill:${g.hue}">${esc(g.label)}</text>`);
    }
    const mainLive = snap.main?.isWorking;
    parts.push(`<circle class="${mainLive ? 'ping' : ''}" cx="${mx}" cy="${cy}" r="22" fill="none" stroke="${H.cyan}" stroke-opacity=".6"/>`);
    parts.push(`<circle cx="${mx}" cy="${cy}" r="22" fill="url(#core)" stroke="${H.cyan}" stroke-width="2"/>`);
    parts.push(`<text x="${mx}" y="${cy + 3}" text-anchor="middle" style="font-weight:900;font-size:10px;fill:url(#brand)">MAIN</text>`);

    const maxSt = Math.max(1, ...list.map((a) => a.stepCount || 1));
    list.forEach((a, i) => {
      const ay = top + 18 + i * rowH;
      const g = groupOf(a);
      const hue = helmHue(a.status);
      const live = a.status === 'running';
      const d = `M${hubX + 42} ${g.y} C${hubX + 64} ${g.y} ${agX - 24} ${ay} ${agX} ${ay}`;
      parts.push(`<path class="${live ? 'flow' : ''}" d="${d}" fill="none" stroke="${hue}" stroke-opacity="${live ? 0.9 : 0.45}" stroke-width="${live ? 2 : 1.4}"${live ? ' stroke-dasharray="4 3"' : ''}/>`);
      const bw = Math.max(12, Math.round(((a.stepCount || 1) / maxSt) * 44));
      parts.push(
        `<g class="node" data-agent="${esc(a.id)}">` +
          `<rect x="${agX}" y="${ay - 10}" width="134" height="20" rx="6" fill="${H.track}" stroke="${hue}" stroke-opacity="${live ? 0.9 : 0.4}"/>` +
          `<rect x="${agX + 2}" y="${ay - 8}" width="${bw}" height="16" rx="4" fill="${hue}" fill-opacity=".22"/>` +
          `<text x="${agX + 7}" y="${ay + 3}" class="ht" style="font-size:10.5px;font-weight:600">${esc(`${agentIcon(a.type)} ${clip(a.description || a.type, 13)}`)}</text>` +
          `<text x="${agX + 129}" y="${ay + 3}" class="hs" text-anchor="end" style="font-size:9.5px;fill:${hue}">${esc(`${a.stepCount || 0}`)}</text>` +
          `</g>`,
      );
    });
    if (list.length === 0) parts.push(`<text x="${agX}" y="${cy + 4}" class="hs">No agents deployed yet.</text>`);
    return { parts: parts.join(''), height: bodyH };
  }

  function matrixSvgBody(snap, top, now) {
    const W = HELM_W;
    const list = (snap.agents || []).slice(0, 12);
    const rowH = 22;
    const bodyH = Math.max(86, list.length * rowH + 26);
    const maxSteps = Math.max(1, ...list.map((a) => a.stepCount || 1));
    const maxTok = Math.max(1, ...list.map((a) => totalTokOf(a.usage) || 1));
    const parts = [
      `<text x="20" y="${top + 14}" class="hl">SQUADRON MATRIX</text>`,
      `<text x="232" y="${top + 14}" class="hl" text-anchor="end">STEPS</text>`,
      `<text x="${W - 20}" y="${top + 14}" class="hl" text-anchor="end">TOKENS</text>`,
    ];
    list.forEach((a, i) => {
      const y = top + 28 + i * rowH;
      const hue = helmHue(a.status);
      const sw = Math.max(4, Math.round(((a.stepCount || 0) / maxSteps) * 76));
      const tw = Math.max(4, Math.round((totalTokOf(a.usage) / maxTok) * 76));
      parts.push(
        `<g class="node" data-agent="${esc(a.id)}">` +
          `<text x="20" y="${y + 8}" class="ht" style="font-size:11px;font-weight:600">${esc(`${agentIcon(a.type)} ${clip(a.description || a.type, 16)}`)}</text>` +
          `<rect x="150" y="${y}" width="76" height="9" rx="4.5" fill="${H.track}"/>` +
          shinyBar(150, y, sw, 9, grad('b', hue)) +
          `<text x="230" y="${y + 8}" class="hs" style="font-size:10px">${esc(a.stepCount || 0)}</text>` +
          `<rect x="262" y="${y}" width="76" height="9" rx="4.5" fill="${H.track}"/>` +
          shinyBar(262, y, tw, 9, grad('b', H.violet)) +
          `<text x="${W - 20}" y="${y + 8}" class="hs" text-anchor="end" style="font-size:10px">${esc(kTokens(totalTokOf(a.usage)))}</text>` +
          `</g>`,
      );
    });
    if (list.length === 0) parts.push(`<text x="20" y="${top + 42}" class="hs">No agents deployed yet.</text>`);
    return { parts: parts.join(''), height: bodyH };
  }

  function agentPodSvg(a, now) {
    const live = a.status === 'running';
    const hue = helmHue(a.status);
    const pct = Math.min(100, Math.max(12, (a.stepCount || 1) * 4));
    const len = 2 * Math.PI * 16;
    const arc = ((len * pct) / 100).toFixed(1);
    return (
      `<svg class="agent-pod-svg" viewBox="0 0 44 44">` +
      `<circle cx="22" cy="22" r="16" fill="${hue}" fill-opacity=".1" stroke="${H.track}" stroke-width="3.5"/>` +
      `<circle cx="22" cy="22" r="16" fill="none" stroke="${hue}" stroke-width="3.5" stroke-linecap="round" stroke-dasharray="${arc} ${len.toFixed(1)}" transform="rotate(-90 22 22)"/>` +
      `${live ? `<circle class="ping" cx="22" cy="22" r="16" fill="none" stroke="${hue}" stroke-width="1.5"/>` : ''}` +
      `<text x="22" y="26.5" text-anchor="middle" style="font-size:14px">${agentIcon(a.type)}</text>` +
      `</svg>`
    );
  }

  function miniSparkSvg(bins, status) {
    const arr = Array.isArray(bins) && bins.length === 12 ? bins : new Array(12).fill(0);
    const top = Math.max(1, ...arr);
    const hue = helmHue(status);
    const bars = arr
      .map((v, i) => {
        const h = Math.max(2, Math.round((v / top) * 18));
        return `<rect x="${i * 8 + 1}" y="${21 - h}" width="6" height="${h}" rx="2" fill="${hue}" fill-opacity="${v > 0 ? 0.8 : 0.18}"/>`;
      })
      .join('');
    return `<svg class="mini-spark" viewBox="0 0 96 24">${bars}</svg>`;
  }

  function blastRadiusSvg(files, motionOn, now) {
    const W = HELM_W;
    const list = (files || []).slice(0, 8);
    const agents = [...new Set(list.flatMap((f) => f.agents || ['Main']))].slice(0, 6);
    const bodyH = Math.max(120, Math.max(list.length, agents.length) * 24 + 28);
    const parts = [`<text x="20" y="20" class="hl">BLAST RADIUS GRAPH</text>`];
    const ayMap = new Map();
    agents.forEach((ag, i) => {
      const y = 38 + i * ((bodyH - 48) / Math.max(1, agents.length));
      ayMap.set(ag, y);
      parts.push(`<rect x="18" y="${y - 9}" width="84" height="18" rx="9" fill="${H.violet}" fill-opacity=".14" stroke="${H.violet}" stroke-opacity=".5"/>`);
      parts.push(`<text x="60" y="${y + 3}" class="chip" text-anchor="middle" style="fill:${H.violet}">${esc(clip(ag, 11))}</text>`);
    });
    const maxC = Math.max(1, ...list.map((f) => f.count || 1));
    list.forEach((f, i) => {
      const y = 38 + i * ((bodyH - 48) / Math.max(1, list.length));
      const bw = Math.max(14, Math.round(((f.count || 1) / maxC) * 48));
      for (const ag of f.agents || ['Main']) {
        const ay = ayMap.get(ag);
        if (ay !== undefined) {
          parts.push(`<path class="flow" d="M102 ${ay} C155 ${ay} 165 ${y} 214 ${y}" fill="none" stroke="${H.cyan}" stroke-opacity=".55" stroke-width="1.5" stroke-dasharray="4 3"/>`);
        }
      }
      parts.push(`<g class="node" data-pick-file="${esc(f.path)}"><rect x="214" y="${y - 9}" width="166" height="18" rx="6" fill="${H.track}" stroke="${H.line}"/><rect x="216" y="${y - 7}" width="${bw}" height="14" rx="4" fill="${H.cyan}" fill-opacity=".22"/><text x="222" y="${y + 3}" class="hs" style="font-size:10px;fill:${H.text}">${esc(clip(baseName(f.path), 19))}</text><text x="374" y="${y + 3}" class="hs" text-anchor="end" style="font-size:9.5px">${f.count}×</text></g>`);
    });
    if (list.length === 0) parts.push(`<text x="20" y="54" class="hs">No files modified yet.</text>`);
    return svgCard(W, bodyH, parts.join(''), H.line, false, motionOn, now);
  }

  function sparkBody(feed, live, x, y, w, h, now) {
    const N = 16;
    const span = 8 * 60 * 1000;
    const t0 = now - span;
    const bins = new Array(N).fill(0);
    for (const s of feed || []) {
      if (s.at >= t0 && s.at <= now) {
        const idx = Math.min(N - 1, Math.max(0, Math.floor(((s.at - t0) / span) * N)));
        bins[idx]++;
      }
    }
    const maxB = Math.max(1, ...bins);
    const pts = bins.map((v, i) => [x + (i / (N - 1)) * w, y + h - 4 - (v / maxB) * (h - 10)]);
    const line = pts.map(([px, py], i) => `${i === 0 ? 'M' : 'L'}${px.toFixed(1)} ${py.toFixed(1)}`).join(' ');
    const area = `${line} L${(x + w).toFixed(1)} ${y + h - 2} L${x.toFixed(1)} ${y + h - 2} Z`;
    const last = pts[pts.length - 1];
    return (
      `<text x="${x}" y="${y + 8}" class="hl">ACTIVITY PULSE (8M)</text>` +
      `<text x="${x + w}" y="${y + 8}" class="hs" text-anchor="end" style="font-size:10px">${(feed || []).length} steps</text>` +
      `<path d="${area}" fill="url(#spark)"/>` +
      `<path d="${line}" fill="none" stroke="${H.cyan}" stroke-width="1.8" stroke-linecap="round"/>` +
      `<circle class="${live ? 'pulse' : ''}" cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="3.2" fill="${H.cyan}"/>`
    );
  }

  function bridgeCard(snap) {
    const W = HELM_W;
    const now = snap.now || Date.now();
    const head = stripBody(snap, now);
    const top = head.height;
    let bodySvg = '';
    let midH = 252;

    if (state.topo === 'dag') {
      const d = dagBody(snap, top, now);
      bodySvg = d.parts;
      midH = d.height;
    } else if (state.topo === 'matrix') {
      const mx = matrixSvgBody(snap, top, now);
      bodySvg = mx.parts;
      midH = mx.height;
    } else {
      const sm = starMapBody(snap, top, now);
      bodySvg = sm.parts;
      midH = sm.height;
    }

    const sparkTop = top + midH + 4;
    const feed = snap.activity || [];
    const spark = sparkBody(feed, head.live, 20, sparkTop, W - 40, 34, now);
    const feedTop = sparkTop + 44;
    const divider = `<line x1="20" y1="${feedTop - 4}" x2="${W - 20}" y2="${feedTop - 4}" stroke="${H.line}"/>`;
    const items = [...feed].reverse().slice(0, 3);
    const fParts = [];
    if (items.length > 1) {
      fParts.push(`<line x1="64" y1="${feedTop + 12}" x2="64" y2="${feedTop + 12 + (items.length - 1) * 24}" stroke="${H.line}" stroke-width="2"/>`);
    }
    items.forEach((s, i) => {
      const y = feedTop + 16 + i * 24;
      const hue = s.outcome ? H.red : feedHue(s.agentId ?? s.agent) === H.text ? H.cyan : feedHue(s.agentId ?? s.agent);
      const name = clip(s.agent || 'Main', 10);
      const cw = name.length * 6.5 + 14;
      fParts.push(
        `<text x="20" y="${y}" class="hs" style="fill:${H.faint};font-size:11px">${esc(clock(s.at).slice(0, 5))}</text>` +
          `<circle class="${i === 0 ? 'pulse' : ''}" cx="64" cy="${y - 4}" r="${i === 0 ? 4 : 3.2}" fill="${hue}"/>` +
          `<rect x="74" y="${y - 13}" width="${cw.toFixed(1)}" height="18" rx="9" fill="${hue}" fill-opacity=".12"/>` +
          `<text x="${(74 + cw / 2).toFixed(1)}" y="${y}" class="chip" text-anchor="middle" style="fill:${hue}">${esc(name)}</text>` +
          `<text x="${(80 + cw).toFixed(1)}" y="${y}" class="hs" style="font-size:12px;fill:${i === 0 ? H.text : H.mute}">${esc(clip(s.label, 30))}</text>`,
      );
    });
    if (items.length === 0) fParts.push(`<text x="20" y="${feedTop + 16}" class="hs">Nothing has run since your last prompt.</text>`);
    const Hh = feedTop + 10 + Math.max(1, items.length) * 24;
    return svgCard(W, Hh, head.parts + bodySvg + spark + divider + fParts.join(''), head.isStuck ? H.red : H.line, head.live, snap.config?.motion !== false, now);
  }

  function lanesSvg(feed, list, motionOn, now) {
    const W = HELM_W;
    const keyOf = (s) => s.agentId ?? 'Main';
    const order = [];
    for (const s of feed) if (!order.includes(keyOf(s))) order.push(keyOf(s));
    const lanes = order.slice(0, 8);
    const t0 = feed.length > 0 ? Math.min(...feed.map((s) => s.at)) : now;
    const t1 = Math.max(now, t0 + 1);
    const LABEL = 104;
    const track = W - 20 - LABEL - 16;
    const parts = [`<text x="20" y="30" class="hl">WHO DID WHAT, WHEN</text>`, `<text x="${W - 20}" y="30" class="hs" text-anchor="end">${esc(duration(t1 - t0))}</text>`];
    lanes.forEach((k, i) => {
      const y = 56 + i * 30;
      const agent = list.find((a) => a.id === k);
      const name = k === 'Main' ? 'Main' : agent?.type ?? 'agent';
      const hue = feedHue(k === 'Main' ? 'Main' : k);
      const live = k === 'Main' || agent?.status === 'running';
      const steps = feed.filter((s) => keyOf(s) === k);
      parts.push(`<text x="20" y="${y + 4}" class="ht" style="font-size:12px;font-weight:600;fill:${hue === H.text ? H.text : hue}">${esc(`${agentIcon(name)} ${clip(name, 9)}`)}</text>`);
      parts.push(`<line class="${live ? 'flow' : ''}" x1="${LABEL + 20}" y1="${y}" x2="${LABEL + 20 + track}" y2="${y}" stroke="${live ? hue : H.line}" stroke-opacity="${live ? 0.35 : 1}" stroke-width="2" ${live ? 'stroke-dasharray="6 3"' : ''}/>`);
      steps.slice(-60).forEach((s, j, arr) => {
        const x = LABEL + 20 + ((s.at - t0) / (t1 - t0)) * track;
        const isLast = live && j === arr.length - 1;
        parts.push(`<circle class="${isLast ? 'pulse' : ''}" cx="${x.toFixed(1)}" cy="${y}" r="${s.outcome ? 4.8 : 3.8}" fill="${s.outcome ? H.red : hue === H.text ? H.cyan : hue}"><title>${esc(`${clock(s.at)} ${s.agent}: ${s.label}`)}</title></circle>`);
      });
    });
    if (lanes.length === 0) parts.push(`<text x="20" y="60" class="hs">No activity yet this prompt.</text>`);
    const Hh = 56 + Math.max(1, lanes.length) * 30 + 6;
    return svgCard(W, Hh, parts.join(''), H.line, false, motionOn, now);
  }

  function timelineSvg(snap) {
    const W = HELM_W;
    const info = snap.main || {};
    const list = snap.agents || [];
    const now = snap.now || Date.now();
    const spans = [];
    if (info.turnStartedAt !== undefined) {
      spans.push({ label: 'Main', depth: 0, from: info.turnStartedAt, to: info.isWorking ? now : (info.turnEndedAt ?? now), status: 'main' });
    }
    for (const r of treeRows(list)) {
      spans.push({ label: r.agent.type, depth: r.depth + 1, from: r.agent.startedAt, to: r.agent.endedAt ?? now, status: r.agent.status });
    }
    const t0 = spans.length ? Math.min(...spans.map((s) => s.from)) : 0;
    const t1 = spans.length ? Math.max(...spans.map((s) => s.to), t0 + 1) : 1;
    const LW = 116;
    const track = W - LW - 24;
    const parts = [`<text x="${LW}" y="18" class="hs">0s</text>`, `<text x="${W - 20}" y="18" class="hs" text-anchor="end">${esc(duration(t1 - t0))}</text>`];
    spans.forEach((s, i) => {
      const y = 26 + i * 22;
      const hue = s.status === 'main' ? H.violet : helmHue(s.status);
      const x1 = LW + ((s.from - t0) / (t1 - t0)) * track;
      const x2 = Math.max(x1 + 4, LW + ((s.to - t0) / (t1 - t0)) * track);
      parts.push(`<text x="${20 + s.depth * 8}" y="${y + 13}" class="hs">${esc(clip(s.label, 14))}</text>`);
      parts.push(`<rect x="${LW}" y="${y + 4}" width="${track}" height="12" rx="3" fill="${H.track}"/>`);
      parts.push(`<rect x="${x1.toFixed(1)}" y="${y + 4}" width="${(x2 - x1).toFixed(1)}" height="12" rx="3" fill="${hue}" fill-opacity=".65"/>`);
    });
    if (spans.length === 0) parts.push(`<text x="20" y="42" class="hs">No spans yet this prompt.</text>`);
    return svgCard(W, 28 + Math.max(1, spans.length) * 22 + 10, parts.join(''), H.line, false, false, now);
  }

  function cacheSvg(all, motionOn, now) {
    const W = HELM_W;
    const rate = cacheRateOf(all);
    const parts = [ringGauge(82, 72, 40, rate, 'ALL AGENTS', H.violet)];
    const rows = [
      ['read from cache', all?.cacheRead ?? 0, H.violet],
      ['sent fresh input', all?.input ?? 0, H.amber],
      ['output generated', all?.output ?? 0, H.cyan],
    ];
    rows.forEach(([label, n, hue], i) => {
      const y = 48 + i * 26;
      parts.push(`<rect x="160" y="${y - 10}" width="12" height="12" rx="3" fill="${hue}"/>`);
      parts.push(`<text x="180" y="${y}" class="hs">${esc(label)}</text>`);
      parts.push(`<text x="${W - 20}" y="${y}" class="hn" text-anchor="end">${esc(kTokens(n))}</text>`);
    });
    return svgCard(W, 148, parts.join(''), H.line, false, motionOn, now);
  }

  function spendSvg(spendByModel, budget, motionOn, now) {
    const W = HELM_W;
    const entries = Object.entries(spendByModel || {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    const total = entries.reduce((n, [, v]) => n + v, 0);
    const scale = Math.max(total, budget || 0, 0.01);
    const hueMap = { neon: H.pink, pro: H.amber, flash: H.cyan, flash_lite: H.green, fable: H.pink, opus: H.amber, sonnet: H.violet, haiku: H.green };
    const w = W - 40;
    const parts = [`<rect x="20" y="20" width="${w}" height="14" rx="7" fill="${H.track}"/>`];
    let x = 20;
    for (const [m, v] of entries) {
      const segW = Math.max(3, (w * v) / scale);
      parts.push(`<rect x="${x.toFixed(1)}" y="20" width="${segW.toFixed(1)}" height="14" rx="4" fill="${hueMap[m] || H.cyan}"><title>${esc(`${m}: ${usd(v)}`)}</title></rect>`);
      x += segW;
    }
    if (budget) {
      const bx = 20 + Math.min(w, (w * budget) / scale);
      parts.push(`<line x1="${bx.toFixed(1)}" y1="12" x2="${bx.toFixed(1)}" y2="42" stroke="${H.text}" stroke-width="2"/>`);
    }
    let lx = 20;
    entries.forEach(([m, v]) => {
      const lbl = `${m} ${usd(v)}`;
      parts.push(`<rect x="${lx}" y="54" width="10" height="10" rx="2" fill="${hueMap[m] || H.cyan}"/><text x="${lx + 14}" y="63" class="hs" style="font-size:11.5px">${esc(lbl)}</text>`);
      lx += 24 + lbl.length * 6.4;
    });
    if (entries.length === 0) parts.push(`<text x="20" y="62" class="hs">No model spend recorded yet.</text>`);
    if (budget) parts.push(`<text x="${W - 20}" y="63" class="hs" text-anchor="end">budget ${esc(usd(budget))}</text>`);
    return svgCard(W, 80, parts.join(''), H.line, false, motionOn, now);
  }

  // ---------- Render ----------
  function renderTabs(snap) {
    const el = document.getElementById('tabs');
    const notesCount = (snap?.notices?.length ?? 0) + (snap?.warnings?.length ?? 0);
    const changesCount = snap?.changes?.length ?? 0;
    el.innerHTML = VIEW_ICONS.map((t) => {
      const badge = t.view === 'notes' ? notesCount : t.view === 'radius' ? changesCount : 0;
      const active = state.view === t.view ? 'active' : '';
      return `<button type="button" class="tab-btn ${active}" data-view="${t.view}" title="${esc(t.label)}">${t.icon}${badge > 0 ? `<span class="tab-badge">${badge}</span>` : ''}</button>`;
    }).join('');
  }

  function renderSettings(cfg) {
    const grid = document.getElementById('settings-grid');
    const items = [
      ['smart', 'Smart rules'],
      ['models', 'Model guard'],
      ['nudges', 'Waste nudges'],
      ['memCache', 'Semantic cache'],
      ['guard', 'Delete guard'],
      ['motion', 'Animations'],
      ['pings', 'Done pings'],
    ];
    grid.innerHTML = items
      .map(([k, label]) => `<button type="button" class="toggle-chip ${cfg?.[k] ? 'on' : ''}" data-cfg="${k}"><span>${esc(label)}</span><span class="toggle-dot"></span></button>`)
      .join('');
    const bi = document.getElementById('budget-input');
    if (document.activeElement !== bi) {
      bi.value = cfg?.budget ? String(cfg.budget) : '';
    }
  }

  function renderDiff(diff) {
    return diff
      .split('\n')
      .map((line) => {
        const cls = line.startsWith('+') ? 'diff-add' : line.startsWith('-') ? 'diff-del' : line.startsWith('@@') ? 'diff-hunk' : '';
        return `<div class="${cls}">${esc(line)}</div>`;
      })
      .join('');
  }

  function renderConvSelect(snap) {
    const sel = document.getElementById('conv-select');
    if (!sel) return;
    const convs = snap.conversations || [];
    const active = snap.conversationId || '';
    const activeTitle = snap.main?.prompt || convs.find((c) => c.id === active)?.title || (active ? active.slice(0, 8) : 'latest');
    const opts = [
      `<option value="" ${!state.selectedConv ? 'selected' : ''}>Auto · ${esc(clip(activeTitle, 18))} (${kTokens(snap.main?.ctxTokens || 0)})</option>`,
      ...convs.map((c) => {
        const dot = c.isWorking ? '🟢 ' : '';
        const ctx = c.ctxTokens ? `${kTokens(c.ctxTokens)}` : '';
        const label = `${dot}${clip(c.title || c.id.slice(0, 8), 22)}${ctx ? ` · ${ctx}` : ''} · ${clock(c.updatedAt).slice(0, 5)}`;
        return `<option value="${esc(c.id)}" ${state.selectedConv === c.id ? 'selected' : ''}>${esc(label)}</option>`;
      }),
    ];
    sel.innerHTML = opts.join('');
  }

  function tokenSaverBar(snap) {
    const info = snap.main || {};
    const sav = snap.savings || {};
    const title = clip(info.prompt || snap.conversationId || 'Active chat', 40);
    const ctxK = kTokens(info.ctxTokens || 0);
    const warnBanner = sav.ctxAlert
      ? `<div class="warn-banner">⚠ Heavy context (${esc(ctxK)} tok) — every solo step re-bills ${esc(ctxK)} tok. Delegate reads/builds or click Optimize.</div>`
      : '';
    return (
      `<div class="saver-bar">` +
      `<div class="roster-top">` +
      `<span style="font-size:11px;font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">📡 ${esc(title)}</span>` +
      `<button type="button" class="btn sm primary" data-optimize-chat="1" title="Inject token-saving rules into this chat">⚡ Optimize Tokens</button>` +
      `</div>` +
      `<div class="saver-pills">` +
      `<span class="saver-pill" style="color:var(--m-green)">💰 Saved ${esc(usd(sav.totalSavedUsd ?? snap.telemetry?.cacheSavedUsd ?? 0))}</span>` +
      `<span class="saver-pill">🛡️ Offloaded ${esc(kTokens(sav.offloadSavedTokens ?? 0))}</span>` +
      `<span class="saver-pill" style="color:var(--m-violet)">🧠 ${esc(snap.semanticCache?.totalHits ?? sav.cacheHits ?? 0)} hits (${esc(snap.semanticCache?.entriesCount ?? 0)})</span>` +
      `<span class="saver-pill">🧊 Cache ${esc(kTokens(snap.allUsage?.cacheRead ?? 0))}</span>` +
      `<span class="saver-pill" style="color:${sav.ctxAlert ? 'var(--m-amber)' : 'var(--m-cyan)'}">📦 ${esc(ctxK)} ctx</span>` +
      `</div>` +
      warnBanner +
      `</div>`
    );
  }

  function renderOverwatch(snap, motionOn, now) {
    const sc = snap.sentryScore || { overall: 100, grade: 'S+', pillars: { cacheScore: 100, reliabilityScore: 100, modelDisciplineScore: 100, headroomScore: 100 } };
    const p = sc.pillars || {};
    const pillars = [
      ['Cache Efficiency', p.cacheScore ?? 0, 'Prompt cache reuse ratio'],
      ['Reliability', p.reliabilityScore ?? 0, 'Zero failed / stuck agents'],
      ['Model Discipline', p.modelDisciplineScore ?? 0, 'Flash / Flash-Lite helper ratio'],
      ['Ctx Headroom', p.headroomScore ?? 0, 'Available Main context window'],
    ];
    const matrix = snap.toolMatrix || [];
    const maxCount = Math.max(1, ...matrix.map((m) => m.count));
    const eco = snap.ecosystem || [];

    const scoreSvg = svgCard(
      HELM_W,
      118,
      ringGauge(68, 56, 32, sc.overall, `GRADE ${sc.grade}`, sc.overall >= 88 ? H.green : sc.overall >= 70 ? H.amber : H.red) +
        `<text x="128" y="34" class="hb" style="font-size:14px;letter-spacing:3px">SENTRY OVERWATCH</text>` +
        `<text x="128" y="53" class="ht" style="font-size:12px">${esc(`${(snap.agents || []).length} deployed agents · ${(snap.activity || []).length} tracked steps`)}</text>` +
        `<text x="128" y="72" class="hs">${esc(`${usd(snap.main?.costUsd)} est. spend · ${kTokens(totalTokOf(snap.allUsage))} total tokens`)}</text>` +
        shinyBar(128, 86, Math.max(24, ((HELM_W - 148) * sc.overall) / 100), 7, grad('b', H.cyan)),
      H.line,
      true,
      motionOn,
      now,
    );

    return (
      tokenSaverBar(snap) +
      `<div class="card">${scoreSvg}</div>` +
      `<div class="section-title">4-Pillar Telemetry Score</div>` +
      `<div class="overwatch-grid">` +
      pillars
        .map(
          ([name, val, sub]) =>
            `<div class="pillar-card"><div class="roster-top"><strong>${esc(name)}</strong><span class="grade-badge">${Math.round(val)}%</span></div>` +
            `<div class="pillar-bar"><div class="pillar-fill" style="width:${Math.min(100, Math.max(0, Math.round(val)))}%"></div></div>` +
            `<div class="muted">${esc(sub)}</div></div>`,
        )
        .join('') +
      `</div>` +
      `<div class="section-title">Tool Execution Matrix (${matrix.length} tools)</div>` +
      `<div class="list-card">` +
      (matrix.length === 0
        ? `<div class="muted">No tool executions captured yet.</div>`
        : matrix
            .map(
              (m) =>
                `<div class="tool-row"><div class="row-item" style="border:none;padding:0"><strong>${esc(m.tool)}</strong><span>${m.count}×${m.errors ? ` <span class="err">(${m.errors} err)</span>` : ''}</span></div>` +
                `<div class="pillar-bar"><div class="pillar-fill" style="width:${Math.round((m.count / maxCount) * 100)}%"></div></div>` +
                `<div class="muted">${esc((m.agents || []).slice(0, 4).join(', '))}</div></div>`,
            )
            .join('')) +
      `</div>` +
      `<div class="section-title">Extension Ecosystem Overwatch (${eco.length})</div>` +
      `<div class="eco-grid">` +
      eco
        .map(
          (e) =>
            `<div class="eco-card"><div class="roster-top"><strong>${esc(e.name)}</strong><span class="status-pill ${e.status === 'online' ? 'done' : ''}">${e.status === 'online' ? '<span class="dot-pulse"></span>' : ''}${esc(e.status)}</span></div>` +
            `<div class="muted">${esc(e.detail)}</div>` +
            `<div class="muted">${esc(e.endpoint || e.link)}</div></div>`,
        )
        .join('') +
      `</div>` +
      `<div class="section-title">Antigravity Model Arsenal &amp; Auto-Router (${(snap.modelCatalog || []).length} models)</div>` +
      `<div class="arsenal-grid">` +
      [
        { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (XH/H/M/L + Orch)', domain: 'Flagship deployed builds, orchestration & apex reasoning' },
        { id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (H/M/L)', domain: 'Security, deep debug & adversarial verification' },
        { id: 'claude-sonnet-5-5-high', name: 'Claude Sonnet 5.5 (H/M/L)', domain: 'Full-stack backend, hooks, APIs & test review' },
        { id: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (XH–L)', domain: '1M context, math, shaders & reverse engineering' },
        { id: 'gemini-4-argon-high', name: 'Gemini 4 Argon / Orch', domain: 'Cross-module planning & multi-agent orchestration' },
        { id: 'gemini-3.8-flash-high', name: 'Gemini 3.8 Flash (H/M/L)', domain: 'Fast UI edits, browser automation & scouting' },
        { id: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B (Medium)', domain: 'High-throughput structured JSON & boilerplate' },
      ]
        .map(
          (m) =>
            `<div class="arsenal-card">` +
            `<div class="roster-top"><strong style="font-size:11px">${esc(m.name)}</strong><button type="button" class="btn sm" data-pick-model="${esc(m.id)}">🚀 Use</button></div>` +
            `<div class="muted" style="font-size:10.5px">${esc(m.domain)}</div>` +
            `</div>`,
        )
        .join('') +
      `</div>` +
      `<div class="section-title">Active Chats &amp; Context Overwatch (${(snap.conversations || []).length})</div>` +
      `<div class="list-card">` +
      ((snap.conversations || []).length === 0
        ? `<div class="muted">No active root chats detected yet.</div>`
        : (snap.conversations || [])
            .map(
              (c) =>
                `<div class="row-item" style="gap:6px;align-items:center">` +
                `<div style="min-width:0;flex:1">` +
                `<div style="font-size:11.5px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${c.isWorking ? '🟢 ' : ''}${esc(c.title || c.id.slice(0, 8))}</div>` +
                `<div class="muted" style="font-size:10.5px">${esc(shortModel(c.model || ''))} · <span style="color:${(c.ctxTokens || 0) >= 150_000 ? 'var(--m-amber)' : 'inherit'}">${esc(kTokens(c.ctxTokens || 0))} ctx</span> · ${c.stepCount ?? 0}st · ${clock(c.updatedAt).slice(0, 5)}</div>` +
                `</div>` +
                `<div class="btn-row">` +
                `<button type="button" class="btn sm ${snap.conversationId === c.id ? 'primary' : ''}" data-watch-conv="${esc(c.id)}">👁️ Watch</button>` +
                `<button type="button" class="btn sm" data-opt-conv="${esc(c.id)}">⚡ Opt</button>` +
                `</div>` +
                `</div>`,
            )
            .join('')) +
      `</div>`
    );
  }

  function render() {
    const snap = state.snap;
    if (!snap) return;
    renderTabs(snap);
    renderSettings(snap.config);
    renderConvSelect(snap);

    const stripEl = document.getElementById('strip');
    const contentEl = document.getElementById('content');
    const now = snap.now || Date.now();
    const motionOn = snap.config?.motion !== false;

    if (snap.empty) {
      stripEl.innerHTML = '';
      contentEl.innerHTML =
        `<div class="list-card"><strong>SENTRY Overwatch is ready</strong><div class="muted">Start a prompt or select a session above to inspect live deployed agents, SENTRY Score, and steering controls.</div></div>` +
        `<div class="section-title">7-Day Efficiency Report</div><div class="markdown-box">${esc(snap.reportMarkdown || '')}</div>`;
      return;
    }

    if (state.view === 'flow') {
      stripEl.innerHTML = '';
    } else {
      const s = stripBody(snap, now);
      stripEl.innerHTML = `<div class="card">${svgCard(HELM_W, s.height, s.parts, s.isStuck ? H.red : H.line, s.live, motionOn, now)}</div>`;
    }

    if (state.view === 'overwatch') {
      contentEl.innerHTML = renderOverwatch(snap, motionOn, now);
      return;
    }

    // Focused agent detail view
    if (state.view === 'flow' && state.focus) {
      const agent = (snap.agents || []).find((a) => a.id === state.focus);
      if (!agent) {
        state.focus = '';
      } else {
        const kids = (snap.agents || []).filter((a) => a.parentId === agent.id);
        contentEl.innerHTML =
          `<div class="btn-row"><button type="button" class="btn sm" data-back="1">← All agents</button>` +
          `<button type="button" class="btn sm primary" data-steer-id="${esc(agent.id)}">🎯 Steer</button>` +
          `<button type="button" class="btn sm" data-open-conv="${esc(agent.id)}">Open chat</button></div>` +
          `<div class="list-card"><div><strong>${agentIcon(agent.type)} ${esc(agent.type)}</strong> · <span class="muted">${esc(agent.model)} · ${esc(agent.status)} · ${duration((agent.endedAt ?? now) - agent.startedAt)}</span></div>` +
          `<div class="muted">${esc(agent.description || '(no description)')}</div>` +
          (agent.doing ? `<div style="margin-top:4px;font-size:12px"><strong>Doing:</strong> ${esc(agent.doing)}</div>` : '') +
          (agent.mission ? `<div class="muted" style="margin-top:4px">Mission: ${esc(agent.mission)}</div>` : '') +
          `<div class="muted" style="margin-top:4px">${agent.stepCount ?? 0} steps · ${kTokens(totalTokOf(agent.usage))} tokens</div></div>` +
          (kids.length > 0
            ? `<div class="section-title">Child helpers</div><div class="btn-row">${kids.map((k) => `<button type="button" class="btn sm" data-open-agent="${esc(k.id)}">${agentIcon(k.type)} ${esc(k.type)}</button>`).join('')}</div>`
            : '') +
          `<div class="section-title">Steps (newest first)</div>` +
          `<div class="list-card">${(agent.steps || []).length === 0 ? '<div class="muted">No steps recorded yet.</div>' : [...agent.steps].reverse().slice(0, 25).map((s) => `<div class="row-item"><span>${s.outcome ? '✗' : '✓'} ${esc(s.label)}</span><span class="muted">${clock(s.at)}</span></div>`).join('')}</div>`;
        return;
      }
    }

    if (state.view === 'flow') {
      const list = snap.agents || [];
      const sorted = [...list].sort((a, b) => {
        if (a.status === 'running' && b.status !== 'running') return -1;
        if (a.status !== 'running' && b.status === 'running') return 1;
        return (b.startedAt || 0) - (a.startedAt || 0);
      });
      const runningCount = sorted.filter((a) => a.status === 'running').length;
      const doneCount = sorted.filter((a) => a.status === 'done').length;
      const stoppedCount = sorted.filter((a) => a.status === 'stopped' || a.status === 'failed').length;
      const rq = state.rosterSearch.trim().toLowerCase();
      const filtered = sorted.filter((a) => {
        if (state.rosterFilter === 'running' && a.status !== 'running') return false;
        if (state.rosterFilter === 'done' && a.status !== 'done') return false;
        if (state.rosterFilter === 'stopped' && a.status !== 'stopped' && a.status !== 'failed') return false;
        if (!rq) return true;
        return `${a.type} ${a.description} ${a.model} ${a.doing || ''}`.toLowerCase().includes(rq);
      });

      const topoBar =
        `<div class="topo-bar">` +
        `<div class="topo-pills">` +
        [
          ['orbit', '✨ Star Map'],
          ['dag', '🧬 Neural DAG'],
          ['matrix', '📊 Matrix'],
        ]
          .map(([k, lbl]) => `<button type="button" class="topo-btn ${state.topo === k ? 'active' : ''}" data-topo="${k}">${lbl}</button>`)
          .join('') +
        `</div>` +
        `<div class="btn-row">` +
        `<button type="button" class="btn sm ${state.missionOpen ? 'primary' : ''}" data-mission-toggle="1">🚀 Deploy</button>` +
        `<button type="button" class="btn sm" data-toggle-motion="1">${motionOn ? '⏸' : '▶'}</button>` +
        `</div>` +
        `</div>`;

      const activePreset = MISSION_PRESETS.find((p) => p.role === state.missionRole) || MISSION_PRESETS[0];
      const preview = routeTaskPreview(state.missionPrompt, state.missionRole, state.missionModel);
      const catalog = snap.modelCatalog || [];
      const modelOptions = [
        `<option value="auto" ${state.missionModel === 'auto' ? 'selected' : ''}>🧠 Auto (SENTRY Decides by Task)</option>`,
        ...catalog.map((m) => `<option value="${esc(m.id)}" ${state.missionModel === m.id ? 'selected' : ''}>★ ${esc(m.label)} — ${esc(clip(m.bestFor, 36))}</option>`),
      ].join('');
      const missionPanel = state.missionOpen
        ? `<div class="mission-box">` +
          `<div class="roster-top"><strong style="font-size:12px">🚀 Deploy Multi-Model Mission</strong><span class="muted">${esc(state.missionModel === 'auto' ? 'Auto-Route' : state.missionModel)}</span></div>` +
          `<div class="filter-row">${MISSION_PRESETS.map((p) => `<button type="button" class="chip-btn ${state.missionRole === p.role ? 'active' : ''}" data-mission-preset="${esc(p.role)}" data-mission-model="${esc(p.model)}">${p.label}</button>`).join('')}</div>` +
          `<select id="mission-model-select" class="mission-model-select">${modelOptions}</select>` +
          `<div id="router-preview" class="router-pill">🧠 SENTRY Pick: <strong>★ ${esc(preview.swarmModel)}</strong> (subagent: <code>${esc(preview.subagentModel)}</code> · ${esc(preview.role)}) — ${esc(preview.reason)}</div>` +
          `<div class="input-row"><input id="mission-prompt" type="text" value="${esc(state.missionPrompt)}" placeholder="${esc(activePreset.placeholder)}"><button id="mission-deploy" type="button" class="btn primary sm">Launch</button></div>` +
          `</div>`
        : '';

      const filterChips = [
        ['all', `All (${sorted.length})`],
        ['running', `Running (${runningCount})`],
        ['done', `Done (${doneCount})`],
        ['stopped', `Stopped (${stoppedCount})`],
      ]
        .map(([k, lbl]) => `<button type="button" class="chip-btn ${state.rosterFilter === k ? 'active' : ''}" data-roster-filter="${k}">${esc(lbl)}</button>`)
        .join('');

      const toolColor = (t) => {
        const s = String(t || '').toLowerCase();
        if (s.includes('browser')) return H.cyan;
        if (s.includes('edit') || s.includes('write')) return H.violet;
        if (s.includes('read')) return H.green;
        if (s.includes('command')) return H.amber;
        return H.blue;
      };

      const rosterHtml =
        `<div class="roster-card">` +
        `<div class="roster-head"><span class="section-title">Deployed Agents (${runningCount} running · ${sorted.length} total)</span></div>` +
        `<div class="filter-row">${filterChips}</div>` +
        `<div class="input-row"><input id="roster-search" type="search" placeholder="Filter agents by role, type, or model..." value="${esc(state.rosterSearch)}"></div>` +
        (filtered.length === 0
          ? `<div class="muted">No deployed agents match this filter.</div>`
          : filtered
              .slice(0, 16)
              .map((a) => {
                const live = a.status === 'running';
                const recent = (a.steps || []).slice(-2).reverse();
                const elapsed = duration((live ? now : a.endedAt ?? now) - (a.startedAt || now));
                const roleTitle = a.description || a.type;
                const tok = totalTokOf(a.usage);
                const mix = a.toolMix || [];
                const mixTotal = Math.max(1, mix.reduce((n, m) => n + m.count, 0));
                const files = a.filesTouched || [];
                return (
                  `<div class="roster-item ${live ? 'running' : ''}">` +
                  `<div class="agent-pod-head">` +
                  agentPodSvg(a, now) +
                  `<div class="agent-pod-meta">` +
                  `<div class="roster-top">` +
                  `<span class="roster-name">${esc(roleTitle)}</span>` +
                  `<span class="status-pill ${esc(a.status)}">${live ? '<span class="dot-pulse"></span>' : ''}${esc(a.status)}</span>` +
                  `</div>` +
                  `<div class="muted">${esc(a.type)} · ★ ${esc(shortModel(a.model).toUpperCase())} · ${a.stepCount ?? 0} steps · ${kTokens(tok)} tok · ${elapsed}</div>` +
                  (a.doing ? `<div style="font-size:11.5px;margin-top:3px;color:var(--m-fg)">${live ? '▸' : '✓'} ${esc(a.doing)}</div>` : '') +
                  `</div>` +
                  `</div>` +
                  `<div class="spark-row">` +
                  `<div style="flex:1;min-width:0">` +
                  (mix.length > 0
                    ? `<div class="tool-mix-bar">${mix.map((m) => `<div class="tool-mix-seg" title="${esc(`${m.tool}: ${m.count}`)}" style="width:${Math.round((m.count / mixTotal) * 100)}%;background:${toolColor(m.tool)}"></div>`).join('')}</div>` +
                      `<div class="muted" style="margin-top:2px">${esc(mix.slice(0, 3).map((m) => `${m.tool} ${m.count}×`).join(' · '))}</div>`
                    : `<div class="muted">Awaiting tool calls…</div>`) +
                  `</div>` +
                  miniSparkSvg(a.sparkBins, a.status) +
                  `</div>` +
                  (files.length > 0
                    ? `<div class="file-chips">${files.slice(0, 4).map((f) => `<span class="file-chip">${esc(f)}</span>`).join('')}</div>`
                    : '') +
                  (recent.length > 0
                    ? `<div class="roster-steps">${recent.map((st) => `<div class="muted">▸ ${esc(clip(st.label, 48))}</div>`).join('')}</div>`
                    : '') +
                  `<div class="btn-row">` +
                  `<button type="button" class="btn sm" data-open-agent="${esc(a.id)}">🔍 Dossier</button>` +
                  `<button type="button" class="btn sm primary" data-steer-id="${esc(a.id)}">🎯 Steer</button>` +
                  (live ? `<button type="button" class="btn sm" data-quick-steer="${esc(a.id)}" data-quick-text="Wrap up your current step and report results now.">⚡ Wrap</button>` : '') +
                  `<button type="button" class="btn sm" data-open-conv="${esc(a.id)}">💬 Chat</button>` +
                  `</div>` +
                  `</div>`
                );
              })
              .join('')) +
        `</div>`;
      contentEl.innerHTML = `${tokenSaverBar(snap)}${topoBar}${missionPanel}<div class="card">${bridgeCard(snap)}</div>${rosterHtml}`;
      return;
    }

    if (state.view === 'activity') {
      const feed = [...(snap.activity || [])].reverse();
      const q = state.feedFilter.trim().toLowerCase();
      const filtered = q ? feed.filter((s) => `${s.agent} ${s.tool} ${s.label}`.toLowerCase().includes(q)) : feed;
      contentEl.innerHTML =
        `<div class="card">${lanesSvg(snap.activity || [], snap.agents || [], motionOn, now)}</div>` +
        `<div class="input-row"><input id="feed-filter" type="search" placeholder="Filter by agent or tool..." value="${esc(state.feedFilter)}"></div>` +
        `<div class="list-card">${filtered.length === 0 ? '<div class="muted">No matching steps.</div>' : filtered.slice(0, 40).map((s) => `<div class="row-item"><span><strong>${esc(s.agent)}</strong> · ${esc(s.label)}</span><span class="muted ${s.outcome ? 'err' : ''}">${clock(s.at)}</span></div>`).join('')}</div>`;
      return;
    }

    if (state.view === 'steer') {
      const running = (snap.agents || []).filter((a) => a.status === 'running');
      const notes = [...(snap.steer || [])].reverse().slice(0, 10);
      contentEl.innerHTML =
        `<div class="section-title">Send steering note (non-interruptive)</div>` +
        `<div class="btn-row"><button type="button" class="btn sm ${state.steerTo === 'main' ? 'primary' : ''}" data-steer-target="main">🧠 Main</button>` +
        running.map((a) => `<button type="button" class="btn sm ${state.steerTo === a.id ? 'primary' : ''}" data-steer-target="${esc(a.id)}">${agentIcon(a.type)} ${esc(a.type)}</button>`).join('') +
        `</div>` +
        `<div class="input-row"><input id="steer-input" type="text" value="${esc(state.steerDraft)}" placeholder="Tell the agent what to adjust on its next step..."><button id="steer-send" type="button" class="btn primary">Send</button></div>` +
        `<div class="btn-row">${STEER_PRESETS.map((p) => `<button type="button" class="btn sm" data-preset="${esc(p.key)}">${esc(p.label)}</button>`).join('')}</div>` +
        `<div class="section-title">Queued & Delivered Notes</div>` +
        `<div class="list-card">${notes.length === 0 ? '<div class="muted">No steering notes sent yet.</div>' : notes.map((n) => `<div class="row-item"><span>${n.deliveredAt ? '<span class="ok">✓</span>' : '<span class="warn">…</span>'} → <strong>${esc(n.toLabel)}</strong>: ${esc(n.text)}</span><span class="muted">${n.deliveredAt ? clock(n.deliveredAt) : 'pending'}</span></div>`).join('')}</div>`;
      return;
    }

    if (state.view === 'notes') {
      const notes = [...(snap.notices || [])].reverse();
      const warns = snap.warnings || [];
      const stuck = snap.stuck || [];
      contentEl.innerHTML =
        stuck
          .map(
            (s) =>
              `<div class="list-card"><div class="err">⏳ ${esc(s.agent.type)} stuck for ${duration(s.ms)}</div><div class="btn-row"><button type="button" class="btn sm" data-quick-steer="${esc(s.agent.id)}" data-quick-text="Skip the slow step if you can, or say what you are waiting for and move on.">Skip slow step</button><button type="button" class="btn sm danger" data-quick-steer="${esc(s.agent.id)}" data-quick-text="Stop now and report what you have and what is left.">Stop & report</button></div></div>`,
          )
          .join('') +
        `<div class="btn-row"><span class="section-title" style="flex:1">Alerts & Waste Caught</span>${notes.length > 0 ? '<button id="clear-notes" type="button" class="btn sm">🧹 Clear</button>' : ''}</div>` +
        `<div class="list-card">${warns.length === 0 && notes.length === 0 ? '<div class="muted">Nothing flagged: no failures, risky commands, waste, or outside writes.</div>' : warns.map((w) => `<div class="row-item"><span class="warn">💡 ${esc(w)}</span></div>`).join('') + notes.map((n) => `<div class="row-item"><span><strong>${esc(n.kind)}</strong> · ${esc(n.agent)}: ${esc(n.text)}</span><span class="muted">${clock(n.at)}</span></div>`).join('')}</div>`;
      return;
    }

    if (state.view === 'radius') {
      const files = [...(snap.changes || [])].sort((a, b) => b.at - a.at);
      const picked = files.find((f) => f.path === state.selectedFile);
      contentEl.innerHTML =
        `<div class="card">${blastRadiusSvg(files, motionOn, now)}</div>` +
        `<div class="section-title">Files Changed (${files.length})</div>` +
        `<div class="list-card">${files.length === 0 ? '<div class="muted">No files edited yet this prompt.</div>' : files.map((f) => `<div class="row-item"><button type="button" class="btn sm" data-pick-file="${esc(f.path)}">${picked?.path === f.path ? '▾' : '±'} ${esc(baseName(f.path))}</button><span class="muted">${f.count}× · ${esc((f.agents || []).join(', '))}</span></div>`).join('')}</div>` +
        (picked
          ? `<div class="section-title">${esc(picked.path)}</div>${(picked.edits || []).map((e) => `<div class="muted">${esc(e.agent)} · ${esc(e.tool)}</div><pre class="diff-box">${renderDiff(e.diff)}</pre>`).join('')}`
          : '');
      return;
    }

    if (state.view === 'cost') {
      const info = snap.main || {};
      const agents = snap.agents || [];
      const tel = snap.telemetry || {};
      contentEl.innerHTML =
        `<div class="vel-grid">` +
        `<div class="vel-box"><div class="vel-val" style="color:var(--m-green)">${esc(usd(tel.cacheSavedUsd ?? 0))}</div><div class="vel-lbl">Cache Saved</div></div>` +
        `<div class="vel-box"><div class="vel-val">${esc(kTokens(tel.tokensPerMin ?? 0))}/m</div><div class="vel-lbl">Burn Rate</div></div>` +
        `<div class="vel-box"><div class="vel-val">${esc(tel.stepsPerMin ?? 0)}/m</div><div class="vel-lbl">Velocity</div></div>` +
        `</div>` +
        `<div class="card">${spendSvg(info.spendByModel, snap.config?.budget, motionOn, now)}</div>` +
        `<div class="section-title">Estimated Session Spend (${usd(info.costUsd)})</div>` +
        `<div class="list-card">` +
        `<div class="row-item"><span>🧠 Main · ${esc(shortModel(info.model))}</span><span>${kTokens(totalTokOf(info.usage))} tok</span></div>` +
        agents.map((a) => `<div class="row-item"><span>${agentIcon(a.type)} ${esc(a.description || a.type)} · ${esc(a.model)}</span><span>${kTokens(totalTokOf(a.usage))} tok</span></div>`).join('') +
        `</div>`;
      return;
    }

    if (state.view === 'timeline') {
      contentEl.innerHTML = `<div class="section-title">Execution Timeline</div><div class="card">${timelineSvg(snap)}</div>`;
      return;
    }

    if (state.view === 'cache') {
      const info = snap.main || {};
      const agents = snap.agents || [];
      const tel = snap.telemetry || {};
      const sc = snap.semanticCache || { entriesCount: 0, totalHits: 0, totalSavedTokens: 0, entries: [] };
      const q = state.cacheSearch.trim().toLowerCase();
      const cached = (sc.entries || []).filter((e) =>
        !q ? true : `${e.prompt} ${e.answerSummary} ${(e.files || []).join(' ')} ${e.project}`.toLowerCase().includes(q),
      );
      contentEl.innerHTML =
        `<div class="vel-grid">` +
        `<div class="vel-box"><div class="vel-val" style="color:var(--m-green)">${esc(usd(snap.savings?.totalSavedUsd ?? tel.cacheSavedUsd ?? 0))}</div><div class="vel-lbl">Total Saved</div></div>` +
        `<div class="vel-box"><div class="vel-val" style="color:var(--m-violet)">${esc(sc.totalHits ?? 0)} hits</div><div class="vel-lbl">Memory Reuse</div></div>` +
        `<div class="vel-box"><div class="vel-val">${esc(kTokens(sc.totalSavedTokens ?? 0))}</div><div class="vel-lbl">Mem Tokens Saved</div></div>` +
        `</div>` +
        `<div class="card">${cacheSvg(snap.allUsage, motionOn, now)}</div>` +
        `<div class="btn-row" style="align-items:center">` +
        `<span class="section-title" style="flex:1;margin:0">Semantic Memory Cache Vault (${sc.entriesCount})</span>` +
        `<button id="cache-seed" type="button" class="btn sm primary">🌱 Seed History</button>` +
        `<button id="cache-clear" type="button" class="btn sm">🧹 Clear</button>` +
        `</div>` +
        `<div class="input-row"><input id="cache-search" type="search" placeholder="Search cached prompts, files, or takeaways..." value="${esc(state.cacheSearch)}"></div>` +
        `<div class="list-card">` +
        (cached.length === 0
          ? `<div class="muted">${sc.entriesCount === 0 ? 'No cached tasks yet. Click "🌱 Seed History" or complete any prompt.' : 'No cached tasks match that filter.'}</div>`
          : cached
              .map(
                (e) =>
                  `<div class="roster-item">` +
                  `<div class="roster-top"><strong style="font-size:11.5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(e.prompt)}</strong><span class="grade-badge">${e.hits || 0}× · ${kTokens(e.savedTokens || 0)}</span></div>` +
                  (e.answerSummary ? `<div class="muted" style="font-size:11px;margin-top:2px">${esc(clip(e.answerSummary, 160))}</div>` : '') +
                  ((e.files || []).length > 0
                    ? `<div class="file-chips" style="margin-top:4px">${e.files.slice(0, 5).map((f) => `<span class="file-chip">${esc(f)}</span>`).join('')}</div>`
                    : '') +
                  `</div>`,
              )
              .join('')) +
        `</div>` +
        `<div class="section-title">Prompt Cache by Agent</div>` +
        `<div class="list-card">` +
        `<div class="row-item"><span>🧠 Main</span><span>${cacheRateOf(info.usage) ?? '?'}% cached</span></div>` +
        agents.map((a) => `<div class="row-item"><span>${agentIcon(a.type)} ${esc(a.description || a.type)}</span><span>${cacheRateOf(a.usage) ?? '?'}% cached</span></div>`).join('') +
        `</div>`;
      return;
    }

    if (state.view === 'reflect') {
      const rc = snap.reflection?.recap;
      const review = snap.reflection?.review;
      contentEl.innerHTML =
        `<div class="btn-row"><button id="reflect-now" type="button" class="btn primary sm">💡 Reflect on this turn</button></div>` +
        (rc
          ? `<div class="list-card"><div class="row-item"><span>Last turn</span><span>${duration(rc.durationMs)} · ${rc.mainSteps + rc.agentSteps} steps · ${rc.agents} helpers · ${kTokens(rc.tokens)} tok · ${rc.cacheRate ?? '?'}% cached</span></div></div>`
          : '') +
        (review ? `<div class="section-title">Turn Critique</div><div class="markdown-box">${esc(review)}</div>` : '') +
        `<div class="section-title">7-Day Efficiency Report</div><div class="markdown-box">${esc(snap.reportMarkdown || '')}</div>` +
        `<div class="section-title">Today's Recap</div><div class="markdown-box">${esc(snap.recapMarkdown || '')}</div>`;
    }
  }

  function renderWithFocusPreserved() {
    const active = document.activeElement;
    const activeId = active?.id;
    const selStart = active && typeof active.selectionStart === 'number' ? active.selectionStart : null;
    const selEnd = active && typeof active.selectionEnd === 'number' ? active.selectionEnd : null;
    render();
    if (activeId === 'steer-input' || activeId === 'feed-filter' || activeId === 'roster-search' || activeId === 'cache-search' || activeId === 'mission-prompt') {
      const nextEl = document.getElementById(activeId);
      if (nextEl) {
        nextEl.focus();
        if (selStart !== null && selEnd !== null && typeof nextEl.setSelectionRange === 'function') {
          nextEl.setSelectionRange(selStart, selEnd);
        }
      }
    }
  }
  document.addEventListener('click', async (ev) => {
    const t = ev.target.closest('button, [data-agent], [data-pick-file]');
    if (!t) return;

    if (t.dataset.topo) {
      state.topo = t.dataset.topo;
      render();
      return;
    }
    if (t.dataset.missionToggle) {
      state.missionOpen = !state.missionOpen;
      render();
      return;
    }
    if (t.dataset.missionPreset) {
      state.missionRole = t.dataset.missionPreset;
      state.missionModel = t.dataset.missionModel || 'auto';
      render();
      return;
    }
    if (t.dataset.pickModel) {
      state.missionModel = t.dataset.pickModel;
      state.missionRole = 'auto';
      state.missionOpen = true;
      state.view = 'flow';
      state.focus = '';
      render();
      return;
    }
    if (t.dataset.watchConv) {
      state.selectedConv = t.dataset.watchConv;
      state.focus = '';
      state.etag = '';
      await poll(true);
      showToast('Watching selected chat');
      return;
    }
    if (t.dataset.optimizeChat || t.dataset.optConv) {
      const targetConv = t.dataset.optConv || currentConv();
      const res = await apiPost('/api/steer', {
        conversationId: targetConv,
        to: 'main',
        toLabel: 'Main',
        text: 'SENTRY Token-Saver directive: Stop doing multi-step exploration in Main context. Delegate reads/searches to Explore (flash_lite), scope builds to builder (flash), pass StartLine/EndLine to read_file, batch commands, and suggest /compact if context is above 150k.',
        wake: false,
      });
      if (res.ok) {
        showToast('Token-Saver rules queued for chat');
        await poll(true);
      } else {
        showToast(res.error || 'Failed to queue optimization');
      }
      return;
    }
    if (t.id === 'mission-deploy') {
      const inp = document.getElementById('mission-prompt');
      const prompt = (inp?.value ?? state.missionPrompt).trim();
      if (!prompt) {
        showToast('Enter a mission description first');
        return;
      }
      const res = await apiPost('/api/mission', {
        conversationId: currentConv(),
        role: state.missionRole,
        model: state.missionModel,
        prompt,
      });
      if (res.ok) {
        state.missionPrompt = '';
        if (inp) inp.value = '';
        const picked = res.decision?.swarmModel || state.missionModel;
        showToast(`Dispatched → ${picked}`);
        await poll(true);
      } else {
        showToast(res.error || 'Mission launch failed');
      }
      return;
    }
    if (t.id === 'refresh-btn') {
      state.etag = '';
      await poll(true);
      showToast('Telemetry refreshed');
      return;
    }
    if (t.dataset.rosterFilter) {
      state.rosterFilter = t.dataset.rosterFilter;
      render();
      return;
    }
    if (t.id === 'settings-btn') {
      state.settingsOpen = !state.settingsOpen;
      document.getElementById('settings-drawer').classList.toggle('hidden', !state.settingsOpen);
      return;
    }
    if (t.dataset.view) {
      state.view = t.dataset.view;
      state.focus = '';
      render();
      return;
    }
    if (t.dataset.agent) {
      if (t.dataset.agent !== 'main') {
        state.focus = t.dataset.agent;
        render();
      }
      return;
    }
    if (t.dataset.openAgent) {
      state.focus = t.dataset.openAgent;
      render();
      return;
    }
    if (t.dataset.back) {
      state.focus = '';
      render();
      return;
    }
    if (t.dataset.steerId) {
      state.steerTo = t.dataset.steerId;
      state.view = 'steer';
      state.focus = '';
      render();
      return;
    }
    if (t.dataset.openConv) {
      window.sidecar?.ui?.toggleConversation?.(t.dataset.openConv);
      return;
    }
    if (t.dataset.steerTarget) {
      state.steerTo = t.dataset.steerTarget;
      render();
      return;
    }
    if (t.dataset.pickFile) {
      state.selectedFile = state.selectedFile === t.dataset.pickFile ? '' : t.dataset.pickFile;
      render();
      return;
    }
    if (t.dataset.cfg) {
      const k = t.dataset.cfg;
      const next = !state.snap?.config?.[k];
      await apiPost('/api/config', { [k]: next });
      showToast(`${k}: ${next ? 'on' : 'off'}`);
      await poll(true);
      return;
    }
    if (t.dataset.toggleMotion) {
      const next = !(state.snap?.config?.motion !== false);
      await apiPost('/api/config', { motion: next });
      await poll(true);
      return;
    }
    if (t.id === 'budget-save') {
      const val = Number(document.getElementById('budget-input').value);
      if (Number.isFinite(val) && val > 0) {
        await apiPost('/api/config', { budget: val });
        showToast(`Budget set to $${val.toFixed(2)}`);
        await poll(true);
      }
      return;
    }
    if (t.id === 'budget-clear') {
      await apiPost('/api/config', { budget: null });
      showToast('Budget cleared');
      await poll(true);
      return;
    }
    if (t.id === 'steer-send') {
      const inp = document.getElementById('steer-input');
      const text = inp?.value?.trim();
      if (!text) return;
      const toLabel = state.steerTo === 'main' ? 'Main' : state.snap?.agents?.find((a) => a.id === state.steerTo)?.type || 'Helper';
      await apiPost('/api/steer', { conversationId: currentConv(), to: state.steerTo, toLabel, text, wake: true });
      state.steerDraft = '';
      if (inp) inp.value = '';
      showToast(`Sent to ${toLabel}`);
      await poll(true);
      return;
    }
    if (t.dataset.preset) {
      const p = STEER_PRESETS.find((x) => x.key === t.dataset.preset);
      if (!p) return;
      const toLabel = state.steerTo === 'main' ? 'Main' : state.snap?.agents?.find((a) => a.id === state.steerTo)?.type || 'Helper';
      await apiPost('/api/steer', { conversationId: currentConv(), to: state.steerTo, toLabel, text: p.text, wake: true });
      showToast(`Sent "${p.label}" to ${toLabel}`);
      await poll(true);
      return;
    }
    if (t.dataset.quickSteer) {
      await apiPost('/api/steer', { conversationId: currentConv(), to: t.dataset.quickSteer, toLabel: 'Helper', text: t.dataset.quickText, wake: true });
      showToast('Steering note queued');
      await poll(true);
      return;
    }
    if (t.id === 'clear-notes') {
      await apiPost('/api/notices/clear', { conversationId: currentConv() });
      await poll(true);
      return;
    }
    if (t.id === 'cache-seed') {
      const res = await apiPost('/api/cache/seed', {});
      showToast(res.ok ? `Seeded ${res.added} tasks (${res.totalEntries} total)` : 'Cache seed failed');
      await poll(true);
      return;
    }
    if (t.id === 'cache-clear') {
      await apiPost('/api/cache/clear', {});
      showToast('Semantic cache cleared');
      await poll(true);
      return;
    }
    if (t.id === 'reflect-now') {
      await apiPost('/api/reflect', { conversationId: currentConv() });
      showToast('Turn critique updated');
      await poll(true);
    }
  });

  document.addEventListener('change', async (ev) => {
    if (ev.target.id === 'conv-select') {
      state.selectedConv = ev.target.value;
      state.focus = '';
      state.etag = '';
      await poll(true);
    } else if (ev.target.id === 'mission-model-select') {
      state.missionModel = ev.target.value || 'auto';
      renderWithFocusPreserved();
    }
  });

  document.addEventListener('input', (ev) => {
    if (ev.target.id === 'feed-filter') {
      state.feedFilter = ev.target.value;
      renderWithFocusPreserved();
    } else if (ev.target.id === 'roster-search') {
      state.rosterSearch = ev.target.value;
      renderWithFocusPreserved();
    } else if (ev.target.id === 'cache-search') {
      state.cacheSearch = ev.target.value;
      renderWithFocusPreserved();
    } else if (ev.target.id === 'mission-prompt') {
      state.missionPrompt = ev.target.value;
      const pill = document.getElementById('router-preview');
      if (pill) {
        const pv = routeTaskPreview(state.missionPrompt, state.missionRole, state.missionModel);
        pill.innerHTML = `🧠 SENTRY Pick: <strong>★ ${esc(pv.swarmModel)}</strong> (subagent: <code>${esc(pv.subagentModel)}</code> · ${esc(pv.role)}) — ${esc(pv.reason)}`;
      }
    } else if (ev.target.id === 'steer-input') {
      state.steerDraft = ev.target.value;
    }
  });

  async function poll(force = false) {
    try {
      const conv = encodeURIComponent(currentConv());
      const q = force || !state.etag ? '' : `&etag=${encodeURIComponent(state.etag)}`;
      const data = await apiGet(`/api/muka?conversationId=${conv}${q}`);
      if (data.unchanged && !force) return;
      if (state.uiVersion && data.uiVersion && state.uiVersion !== data.uiVersion) {
        location.reload();
        return;
      }
      if (data.uiVersion) state.uiVersion = data.uiVersion;
      state.etag = data.etag || '';
      state.snap = data;
      renderWithFocusPreserved();
    } catch {
      // Transient backend poll failure; retry next tick.
    }
  }

  poll(true);
  setInterval(() => poll(false), POLL_MS);
})();
