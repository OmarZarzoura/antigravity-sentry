/**
 * Shell command analysis, delete detection, risky-command detection, and path/blast-radius checks.
 * Supports bash, powershell, and cmd.exe syntax so Antigravity's run_command is parsed accurately
 * on Windows (PowerShell), macOS, and Linux.
 */

import { lstat, readdir } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';

const BASH_ESCAPABLE = new Set([';', '&', '|', '(', ')', '<', '>', '{', '}', '`', '"', "'", ' ', '\t', '$', '#', '\\']);
const DQ_ESCAPABLE = new Set(['"', '\\', '$', '`']);
const NEST_CAP = 6;
const WRAP_CAP = 6;
const QUOTED = '\u0001';

export const clean = (s) =>
  String(s ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/(\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uFFFE\uFFFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

export const clip = (s, n) =>
  n <= 1 ? (s.length > 0 ? '…' : '') : s.length > n ? `${s.slice(0, n - 1)}…` : s;

export const baseName = (p) => String(p ?? '').split(/[\\/]/).filter(Boolean).pop() ?? String(p ?? '');

export const defaultDialect = () => (process.platform === 'win32' ? 'powershell' : 'bash');

const dropHereStrings = (s) => {
  let out = '';
  let i = 0;
  const open = /@(["'])\r?\n/g;
  for (;;) {
    open.lastIndex = i;
    const m = open.exec(s);
    if (!m) return out + s.slice(i);
    out += `${s.slice(i, m.index)}""`;
    const close = s.indexOf(`\n${m[1]}@`, m.index + 2);
    if (close < 0) return out;
    i = close + 3;
  }
};

/**
 * Splits a shell command string into simple commands (arrays of words),
 * honoring dialect quotes, escapes, comments, heredocs, here-strings, and $()/backticks.
 */
export function commandWords(command, dialect = defaultDialect(), depth = 0) {
  const bash = dialect === 'bash';
  const ps = dialect === 'powershell';
  const cmd = dialect === 'cmd';
  const src = String(command ?? '');
  const n = src.length;
  const segments = [];
  const inner = [];
  const heredocs = [];
  let words = [];
  let word = '';
  let hasWord = false;
  let quote;
  let afterCall = false;

  const endWord = () => {
    if (hasWord) {
      words.push(word);
      afterCall = false;
    }
    word = '';
    hasWord = false;
  };
  const endSegment = () => {
    endWord();
    if (words.length > 0) segments.push(words);
    words = [];
  };
  const quoteEnd = (j) => {
    const q = src[j];
    for (let k = j + 1; k < n; k++) {
      const c = src[k];
      if (q === '"' && ((bash && c === '\\') || (ps && c === '`'))) k++;
      else if (c === q) return k;
    }
    return n;
  };
  const closer = (i, open, close) => {
    let level = 1;
    for (let j = i; j < n; j++) {
      const ch = src[j];
      if (open !== close && (ch === '"' || (ch === "'" && !cmd))) j = quoteEnd(j);
      else if (ch === open && open !== close) level++;
      else if (ch === close && --level === 0) return j;
    }
    return n;
  };
  const subst = (start, end) => {
    if (depth < NEST_CAP) inner.push(src.slice(start, end));
  };

  for (let i = 0; i < n; i++) {
    const ch = src[i];
    const nx = src[i + 1];
    if (quote === "'") {
      if (ch === "'") quote = undefined;
      else word += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = undefined;
      else if (bash && ch === '\\' && nx !== undefined && DQ_ESCAPABLE.has(nx)) word += src[++i];
      else if (ps && ch === '`' && nx !== undefined) word += src[++i];
      else if (!cmd && ch === '$' && nx === '(') {
        const end = closer(i + 2, '(', ')');
        subst(i + 2, end);
        i = end;
      } else if (bash && ch === '`') {
        const end = closer(i + 1, '`', '`');
        subst(i + 1, end);
        i = end;
      } else word += ch;
      continue;
    }
    if (ch === '"' || (ch === "'" && !cmd)) {
      if (ps && !hasWord && !afterCall) word += QUOTED;
      quote = ch;
      hasWord = true;
      continue;
    }
    if (ch === '\n') {
      endSegment();
      if (heredocs.length > 0) {
        let j = i + 1;
        for (const h of heredocs) {
          while (j < n) {
            const eol = src.indexOf('\n', j);
            const end = eol < 0 ? n : eol;
            let line = src.slice(j, end).replace(/\r$/, '');
            if (h.tabs) line = line.replace(/^\t+/, '');
            j = end + 1;
            if (line === h.word) break;
          }
        }
        heredocs.length = 0;
        i = j - 1;
      }
      continue;
    }
    if (bash && ch === '<' && nx === '<' && src[i + 2] === '<') {
      endWord();
      i += 2;
      continue;
    }
    if (bash && ch === '<' && nx === '<') {
      const m = src.slice(i, i + 200).match(/^<<(-?)[ \t]*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/);
      if (m) {
        heredocs.push({ word: m[3], tabs: m[1] === '-' });
        endWord();
        i += m[0].length - 1;
        continue;
      }
    }
    if (bash && ch === '\\' && nx === '\n') {
      i++;
    } else if (bash && ch === '\\' && nx !== undefined && BASH_ESCAPABLE.has(nx)) {
      word += nx;
      hasWord = true;
      i++;
    } else if (ps && ch === '`' && nx !== undefined) {
      if (nx !== '\n' && nx !== '\r') word += nx;
      if (nx !== '\n' && nx !== '\r') hasWord = true;
      i++;
    } else if (ps && ch === '<' && nx === '#') {
      const end = src.indexOf('#>', i + 2);
      i = end < 0 ? n : end + 1;
    } else if (ch === '#' && !hasWord && !cmd) {
      while (i + 1 < n && src[i + 1] !== '\n') i++;
    } else if (bash && ch === '(' && nx === '(' && !hasWord) {
      const end = closer(i + 2, '(', ')');
      word += src.slice(i, end + 2);
      hasWord = true;
      i = end + 1;
    } else if (!cmd && ch === '$' && nx === '{') {
      const end = closer(i + 2, '{', '}');
      word += src.slice(i, end + 1);
      hasWord = true;
      i = end;
    } else if (ps && ch === '@' && !hasWord && (nx === '{' || nx === '"' || nx === "'")) {
      if (nx === '{') {
        const end = closer(i + 2, '{', '}');
        word += src.slice(i, end + 1);
        hasWord = true;
        i = end;
      } else {
        const close = src.indexOf(`\n${nx}@`, i + 2);
        const end = close < 0 ? n : close + 2;
        word += '@…@';
        hasWord = true;
        i = end;
      }
    } else if (bash && ch === '(' && word.endsWith('=')) {
      const end = closer(i + 1, '(', ')');
      word += src.slice(i, end + 1);
      hasWord = true;
      i = end;
    } else if (!cmd && ch === '$' && nx === '(') {
      const end = closer(i + 2, '(', ')');
      subst(i + 2, end);
      word += '$(…)';
      hasWord = true;
      i = end;
    } else if (ch === ' ' || ch === '\t' || ch === '\r') {
      endWord();
    } else if (ch === ';' || ch === '&' || ch === '|' || ch === '(' || ch === ')' || ch === '{' || ch === '}' || (bash && ch === '`')) {
      if (bash && ch === '`') {
        const end = closer(i + 1, '`', '`');
        subst(i + 1, end);
        i = end;
      }
      endSegment();
      if (ps && ch === '&' && nx !== '&' && src[i - 1] !== '&') afterCall = true;
    } else {
      word += ch;
      hasWord = true;
    }
  }
  endSegment();
  for (const text of inner) segments.push(...commandWords(text, dialect, depth + 1));
  return segments;
}

const PREFIXES = {
  sudo: new Set(['-u', '-g', '-C', '-h', '-p', '-r', '-t', '-U', '-D', '-R', '-T']),
  doas: new Set(['-u', '-C']),
  xargs: new Set(['-n', '-I', '-L', '-P', '-s', '-d', '-E', '-a']),
  env: new Set(['-u', '-C', '-S']),
  nice: new Set(['-n']),
  ionice: new Set(['-c', '-n', '-p']),
  timeout: new Set(['-s', '-k', '--signal', '--kill-after']),
  command: new Set(),
  builtin: new Set(),
  nohup: new Set(),
  time: new Set(),
  exec: new Set(['-a']),
  busybox: new Set(),
  stdbuf: new Set(['-i', '-o', '-e']),
  then: new Set(),
  do: new Set(),
  else: new Set(),
  '!': new Set(),
  '.': new Set(),
  if: new Set(),
  elif: new Set(),
  while: new Set(),
  until: new Set(),
};

const CMD_COMPARE = /^(==|equ|neq|lss|leq|gtr|geq)$/i;
const unquote = (s) => (s.includes(QUOTED) ? s.split(QUOTED).join('') : s);

function commandOf(input, dialect = defaultDialect()) {
  const words = [...input];
  let i = 0;
  for (;;) {
    const w = words[i];
    if (w === undefined) return undefined;
    const lower = baseName(w).toLowerCase().replace(/\.exe$/, '');
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
      i++;
      continue;
    }
    if (dialect === 'powershell' && /^[$[]/.test(w)) {
      let k = i;
      let rest;
      for (; k < Math.min(words.length, i + 6); k++) {
        const t = words[k];
        if (t.startsWith('-') || t.startsWith(QUOTED)) break;
        const m = t.match(/^(.*?)(\?\?=|[-+*/%]?=)(.*)$/);
        if (m) {
          rest = m[3];
          break;
        }
      }
      if (rest !== undefined) {
        if (rest !== '') {
          words[k] = rest;
          i = k;
        } else {
          i = k + 1;
        }
        continue;
      }
    }
    if (dialect === 'cmd' && lower === 'if') {
      i++;
      if (words[i]?.toLowerCase() === '/i') i++;
      if (words[i]?.toLowerCase() === 'not') i++;
      const test = words[i]?.toLowerCase();
      if (test === 'exist' || test === 'errorlevel' || test === 'defined' || test === 'cmdextversion') i += 2;
      else if (CMD_COMPARE.test(words[i + 1] ?? '')) i += 3;
      else i++;
      continue;
    }
    const opts = PREFIXES[lower];
    if (!opts) break;
    i++;
    while (i < words.length && words[i].startsWith('-')) {
      const opt = words[i];
      i++;
      if (opt === '--') break;
      if (opts.has(opt) && !opt.includes('=')) i++;
    }
    if (lower === 'timeout' && words[i] !== undefined && /^\d/.test(words[i])) i++;
  }
  const first = words[i];
  if (first === undefined) return undefined;
  if (dialect === 'powershell' && first.startsWith(QUOTED)) return undefined;
  return {
    name: baseName(unquote(first)).toLowerCase().replace(/\.exe$/, ''),
    args: words.slice(i + 1).map(unquote),
  };
}

const gitArgs = (args) => {
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) {
    const a = args[i];
    i += a === '-C' || a === '-c' || a === '--git-dir' || a === '--work-tree' || a === '--namespace' ? 2 : 1;
  }
  return args.slice(i);
};

function wrapped(name, args) {
  if (['bash', 'sh', 'zsh', 'dash', 'ksh'].includes(name)) {
    const c = args.findIndex((a) => /^-[a-z]*c[a-z]*$/i.test(a));
    return c >= 0 && args[c + 1] !== undefined ? { text: args[c + 1], dialect: 'bash' } : undefined;
  }
  const rejoin = (list) => (list.length === 1 ? list[0] : list.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' '));
  if (name === 'cmd') {
    const c = args.findIndex((a) => /^\/+[ck]$/i.test(a));
    return c >= 0 ? { text: rejoin(args.slice(c + 1)), dialect: 'cmd' } : undefined;
  }
  if (name === 'powershell' || name === 'pwsh') {
    const c = args.findIndex((a) => /^-(c|command)$/i.test(a));
    return c >= 0 ? { text: rejoin(args.slice(c + 1)), dialect: 'powershell' } : undefined;
  }
  if (args.length === 0) return undefined;
  if (name === 'eval') return { text: args.join(' '), dialect: 'bash' };
  if (name === 'iex' || name === 'invoke-expression') return { text: args.join(' '), dialect: 'powershell' };
  return undefined;
}

const DELETERS = new Set(['rm', 'rmdir', 'unlink', 'shred', 'del', 'erase', 'rd', 'remove-item', 'ri', 'srm']);
const CMD_STYLE = new Set(['del', 'erase', 'rd', 'rmdir']);
const PS_VALUED = /^-(erroraction|ea|warningaction|wa|informationaction|infa|errorvariable|ev|warningvariable|wv|informationvariable|iv|outvariable|ov|outbuffer|ob|pipelinevariable|pv|filter|include|exclude|credential|stream)$/i;

/**
 * Extracts file/folder delete invocations and their target paths from a command line.
 */
export function findDeletes(command, dialect = defaultDialect(), depth = 0) {
  const plans = [];
  for (const words of commandWords(command, dialect)) {
    const cmd = commandOf(words, dialect);
    if (!cmd) continue;
    const { name, args } = cmd;
    const paths = (list) => {
      const out = [];
      for (let i = 0; i < list.length; i++) {
        const a = list[i];
        const colon = a.match(/^-(path|literalpath|lp):(.+)$/i);
        if (/^(\d+|&|\*)?>>?&\d*$/.test(a)) continue;
        if (/^(\d+|&|\*)?(>>?|<)$/.test(a)) {
          i++;
          continue;
        }
        if (/^(\d+|&|\*)?(>>?|<)/.test(a)) continue;
        if (colon) out.push(...colon[2].split(','));
        else if (/^-(path|literalpath|lp)$/i.test(a)) {
          if (list[i + 1] !== undefined) out.push(...list[i + 1].split(','));
          i++;
        } else if (PS_VALUED.test(a)) i++;
        else if (CMD_STYLE.has(name) && /^\/[a-z]$/i.test(a)) continue;
        else if (!a.startsWith('-') && a !== '--') out.push(a);
      }
      return out.filter((p) => p !== '');
    };
    const inner = depth < WRAP_CAP ? wrapped(name, args) : undefined;
    if (inner !== undefined) {
      plans.push(...findDeletes(inner.text, inner.dialect, depth + 1));
      continue;
    }
    const git = name === 'git' ? gitArgs(args) : [];
    const isDry = (list) => list.some((a) => a === '-n' || a === '--dry-run' || /^-[a-z]*n[a-z]*$/i.test(a));
    if (DELETERS.has(name)) {
      plans.push({ command: `${name} ${args.join(' ')}`.trim(), targets: paths(args) });
    } else if (git[0] === 'rm' && !git.includes('--cached') && !isDry(git.slice(1))) {
      plans.push({ command: `git ${git.join(' ')}`, targets: paths(git.slice(1)) });
    } else if (git[0] === 'clean' && git.some((a) => /^-[a-z]*f/i.test(a) || a === '--force') && !isDry(git.slice(1))) {
      plans.push({ command: `git ${git.join(' ')}`, targets: ['(untracked files)'] });
    } else if (name === 'find') {
      const execs = args.flatMap((a, i) => (a === '-exec' || a === '-execdir' ? [i] : [])).slice(0, 5);
      const deletes =
        args.includes('-delete') ||
        execs.some(
          (i) =>
            DELETERS.has(baseName(args[i + 1] ?? '').toLowerCase()) ||
            (depth < 3 && findDeletes(args.slice(i + 1, i + 30).join(' '), dialect, depth + 1).length > 0),
        );
      if (deletes) {
        const start = [];
        for (const a of args) {
          if (a.startsWith('-') || a === '!' || a === '(') break;
          start.push(a);
        }
        plans.push({
          command: `find ${args.join(' ')}`,
          targets: start.length > 0 ? start.map((s) => `${s} (matching files)`) : ['. (matching files)'],
        });
      }
    }
  }
  const unquoted =
    dialect === 'powershell'
      ? dropHereStrings(String(command ?? '')).replace(/"(?:[^"`]|`.)*"|'(?:[^']|'')*'/g, '""')
      : String(command ?? '').replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');
  if (
    plans.length === 0 &&
    dialect !== 'cmd' &&
    /\[(system\.)?io\.(file|directory)\]::delete\s*\(|\$_\.delete\(\s*\)|\.delete\(\s*\$true\s*\)/i.test(unquoted)
  ) {
    plans.push({ command: clip(clean(command), 200), targets: [] });
  }
  return plans;
}

const DB_CLIENTS = new Set([
  'psql', 'mysql', 'mariadb', 'sqlite3', 'sqlcmd', 'mongo', 'mongosh', 'duckdb', 'clickhouse-client', 'cockroach', 'bq',
]);

const RISKY = [
  {
    test: (n, a) =>
      n === 'git' &&
      gitArgs(a)[0] === 'push' &&
      gitArgs(a).some((x) => x === '-f' || x.startsWith('--force') || (x.startsWith('+') && x.length > 1)),
    why: 'force-pushes',
  },
  {
    test: (n, a) => n === 'git' && gitArgs(a)[0] === 'reset' && gitArgs(a).includes('--hard'),
    why: 'discards uncommitted changes (git reset --hard)',
  },
  {
    test: (n, a) => {
      const g = gitArgs(a);
      return (
        n === 'git' &&
        (g[0] === 'checkout' || g[0] === 'restore') &&
        (g.includes('--') || g.includes('.')) &&
        !g.includes('-b') &&
        !g.includes('--staged') &&
        !g.includes('-S')
      );
    },
    why: 'discards file changes',
  },
  {
    test: (n, a) => n === 'git' && gitArgs(a)[0] === 'branch' && gitArgs(a).some((x) => x === '-D'),
    why: 'deletes a branch',
  },
  {
    test: (n, a) =>
      ['npm', 'pnpm', 'yarn', 'bun', 'pip', 'pip3', 'uv', 'cargo', 'gem', 'choco', 'winget', 'brew', 'apt', 'apt-get'].includes(n) &&
      ['install', 'i', 'add', 'update', 'upgrade', 'uninstall', 'remove'].includes(a[0] ?? ''),
    why: 'installs or removes packages',
  },
  {
    test: (n, a) =>
      ['chmod', 'chown', 'icacls', 'takeown'].includes(n) &&
      a.some((x) => /^-R$|^\/t$|^-[a-z]*R[a-z]*$|^0?777$/.test(x)),
    why: 'changes permissions widely',
  },
  {
    test: (n) => ['mkfs', 'dd', 'format', 'diskpart', 'fdisk'].includes(n),
    why: 'writes to disks',
  },
  {
    test: (n, a) =>
      n === 'set-executionpolicy' ||
      n === 'setx' ||
      (n === 'reg' && ['add', 'delete', 'import', 'restore', 'load', 'unload', 'copy'].includes((a[0] ?? '').toLowerCase())),
    why: 'changes system settings',
  },
  {
    test: (n, a) => ['kubectl', 'terraform', 'helm'].includes(n) && ['delete', 'destroy', 'apply', 'uninstall'].includes(a[0] ?? ''),
    why: 'changes infrastructure',
  },
  {
    test: (n, _a, line) => DB_CLIENTS.has(n) && /\bdrop\s+(table|database|schema)\b|\btruncate\s+table\b/i.test(line),
    why: 'drops database data',
  },
  {
    test: (n, a) =>
      ['sh', 'bash', 'zsh', 'iex', 'invoke-expression'].includes(n) &&
      a.every((x) => x.startsWith('-')) &&
      !a.some((x) => /^-[a-z]*c[a-z]*$/i.test(x)),
    why: 'runs a script piped in from elsewhere',
  },
];

/**
 * Flags non-delete risky operations in a command string.
 */
export function findRisks(command, dialect = defaultDialect(), depth = 0) {
  const out = [];
  for (const words of commandWords(command, dialect)) {
    const cmd = commandOf(words, dialect);
    if (!cmd) continue;
    const inner = depth < WRAP_CAP ? wrapped(cmd.name, cmd.args) : undefined;
    if (inner) {
      for (const why of findRisks(inner.text, inner.dialect, depth + 1)) {
        if (!out.includes(why)) out.push(why);
      }
      continue;
    }
    const line = unquote(words.join(' '));
    for (const r of RISKY) {
      if (r.test(cmd.name, cmd.args, line) && !out.includes(r.why)) out.push(r.why);
    }
  }
  return out;
}

/**
 * Normalizes a path for cross-platform workspace comparison.
 */
export function normPath(p, root) {
  let s = String(p ?? '').trim().replace(/\\/g, '/');
  const m = s.match(/^\/([a-zA-Z])(\/|$)/);
  if (m && root && /^[a-zA-Z]:/.test(root)) s = `${m[1]}:/${s.slice(3)}`;
  const isAbs = /^[a-zA-Z]:\//.test(s) || s.startsWith('/');
  if (!isAbs && root) s = `${normPath(root)}/${s}`;
  const parts = [];
  const lead = s.match(/^([a-zA-Z]:)?\/+/)?.[0] ?? '';
  for (const part of s.slice(lead.length).split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  const out = `${lead.replace(/\/+$/, '/')}${parts.join('/')}`;
  return /^[a-zA-Z]:/.test(out) ? out.toLowerCase() : out;
}

/**
 * Returns true if `path` falls outside `root` (or any root in `workspacePaths`).
 */
export function isOutside(path, roots) {
  const list = Array.isArray(roots) ? roots.filter(Boolean) : roots ? [roots] : [];
  if (list.length === 0) return false;
  if (/^(~|\$|%)/.test(path)) return true;
  return list.every((root) => {
    const isWin = /^[a-zA-Z]:|\\/.test(root) || /^[a-zA-Z]:|\\/.test(path);
    const fix = (s) => {
      const t = String(s).replace(/^\\\\\?\\|^\/\/\?\//, '');
      return isWin ? t.replace(/^\/([a-zA-Z])(\/|$)/, '$1:/') : t;
    };
    const r = normPath(fix(root)).replace(/\/$/, '');
    const p = normPath(fix(path), fix(root));
    return p !== r && !p.startsWith(`${r}/`);
  });
}

const formatBytes = (n) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${n} B`;

const COUNT_CAP = 5000;
const DIR_CAP = 500;
const DEPTH_CAP = 12;
const MEASURE_MS = 1500;

async function measureTarget(target, cwd, deadline) {
  if (/[*?[\]]|\(untracked files\)|\(matching files\)/.test(target) || target.startsWith('~') || target.startsWith('$') || target.startsWith('%')) {
    return { label: `${target} (pattern, not measured)`, files: 0, bytes: 0, isPartial: true };
  }
  const abs = isAbsolute(target) ? target : cwd ? resolve(cwd, target) : target;
  const st = await lstat(abs).catch(() => undefined);
  if (!st) return { label: `${target} (not found here)`, files: 0, bytes: 0, isPartial: true };
  if (!st.isDirectory()) return { label: target, files: 1, bytes: st.size, isPartial: false };

  let files = 0;
  let size = 0;
  let dirs = 0;
  let isPartial = false;

  const walk = async (dir, depth) => {
    if (files >= COUNT_CAP || ++dirs > DIR_CAP || depth > DEPTH_CAP || Date.now() > deadline) {
      isPartial = true;
      return;
    }
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => undefined);
    if (!entries) {
      isPartial = true;
      return;
    }
    for (const entry of entries) {
      if (files >= COUNT_CAP) {
        isPartial = true;
        return;
      }
      const full = resolve(dir, entry.name);
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        await walk(full, depth + 1);
      } else {
        files++;
        const est = await lstat(full).catch(() => undefined);
        if (est) size += est.size;
      }
    }
  };
  await walk(abs, 0);
  return { label: `${target}/`, files, bytes: size, isPartial };
}

/**
 * Produces a compact blast-radius summary of delete targets within MEASURE_MS.
 */
export async function blastSummary(plans, cwd) {
  const allTargets = plans.flatMap((p) => p.targets);
  const targets = allTargets.slice(0, 10);
  if (targets.length === 0) return clip(clean(plans.map((p) => p.command).join('; ')), 200);
  const deadline = Date.now() + MEASURE_MS;
  const timed = (t) =>
    Promise.race([
      measureTarget(t, cwd, deadline),
      new Promise((res) =>
        setTimeout(() => res({ label: `${t} (not measured in time)`, files: 0, bytes: 0, isPartial: true }), MEASURE_MS + 200),
      ),
    ]);
  const prints = await Promise.all(targets.map((t) => timed(clean(t))));
  const parts = prints.map((f) =>
    f.files > 0
      ? `${clip(f.label, 60)} · ${f.files.toLocaleString('en-US')}${f.isPartial ? '+' : ''} file${f.files === 1 ? '' : 's'} (${formatBytes(f.bytes)})`
      : clip(f.label, 80),
  );
  const total = prints.reduce((n, f) => n + f.files, 0);
  const extra = allTargets.length - targets.length;
  return `${parts.join('; ')}${extra > 0 ? `; and ${extra} more` : ''}${prints.length > 1 && total > 0 ? ` — ${total.toLocaleString('en-US')} files in all` : ''}`;
}
