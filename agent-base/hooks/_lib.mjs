// hooks/_lib.mjs — 共享能力：stdin、账本定位、脱敏、截断、加锁、轮转
// 依赖：仅 Node 内置模块（本机无 jq，也不引入第三方包）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const RAW_MAX_BYTES = 8192; // 原始输出截断阈值（FR-04）
export const DISK_MAX_CHARS = 3500; // 单条证据落盘上限，保证一次 append 足够小
export const LINE_MAX_CHARS = 400;
export const ROTATE_BYTES = 5 * 1024 * 1024; // 5MB 轮转（FR-04 / V7）
export const LOCK_TIMEOUT_MS = 3000;

const EVIDENCE_HEADER = [
  '# 证据账本（只追加，不写结论）',
  '',
  '> 由 hooks/append-evidence.mjs 自动写入；格式 `[E#] 时间 · 工具`。',
  '> 截断 8KB、脱敏、超过 5MB 轮转为 `evidence-<时间戳>.md`。',
  '',
].join('\n');

export function debug(...args) {
  if (process.env.AGENT_BASE_DEBUG) process.stderr.write(`[agent-base] ${args.join(' ')}\n`);
}

export function readStdin(timeoutMs = 5000) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    let data = '';
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      process.stdin.pause();
      resolve(data);
    };
    const timer = setTimeout(finish, timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
    process.stdin.resume();
  });
}

export function parseHookInput(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    debug('stdin 不是 JSON，忽略');
    return null;
  }
}

export function baseHome() {
  return process.env.AGENT_BASE_HOME || path.join(os.homedir(), '.agent-base');
}

/** 定位当前任务目录：显式环境变量 → tasks/.active → 自身位于 tasks/<id> */
export function findTaskDir(input = {}) {
  const explicit = process.env.AGENT_TASK_DIR;
  if (explicit) {
    const abs = path.resolve(explicit);
    if (fs.existsSync(path.join(abs, 'evidence.md'))) return abs;
  }

  let dir = path.resolve(input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd());
  for (let i = 0; i < 8; i += 1) {
    if (path.basename(path.dirname(dir)) === 'tasks' && fs.existsSync(path.join(dir, 'evidence.md'))) {
      return dir;
    }
    const tasksRoot = path.join(dir, 'tasks');
    const activeFile = path.join(tasksRoot, '.active');
    if (fs.existsSync(activeFile)) {
      const id = fs.readFileSync(activeFile, 'utf8').trim();
      if (id) {
        const taskDir = path.join(tasksRoot, id);
        if (fs.existsSync(taskDir)) return taskDir;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function stamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

export function fileStamp(date = new Date()) {
  return stamp(date).replace(/[-: ]/g, '');
}

/** 脱敏：密码、Token、Bearer/Basic、私钥块、带密码的连接串、JSON 敏感键（FR-04 / V6） */
export function redact(text) {
  if (!text) return '';
  let out = String(text);

  // 私钥块必须先整体替换，否则会被后续逐行规则拆散
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    '[REDACTED PRIVATE KEY]',
  );

  // Authorization: Basic/Bearer/Digest/Token <credential>（Basic 的 base64 也要吃掉）
  out = out.replace(
    /\b(Authorization\s*[:=]\s*)(Basic|Bearer|Digest|Token)\s+[^\s"',;]{4,}/gi,
    '$1$2 ***',
  );
  // 常见认证/会话头
  out = out.replace(
    /\b(X-Api-Key|X-Auth-Token|Api-Key|Cookie|Set-Cookie)\s*[:=]\s*[^\s"',;]{4,}/gi,
    '$1: ***',
  );

  // key=value / key: value 形式
  out = out.replace(
    /((?:[A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|secret[_-]?key|authorization|private[_-]?key)[A-Za-z0-9_.-]*)\s*["']?\s*[:=]\s*)(["']?)([^\s"',;]{1,300})\2/gi,
    (_m, prefix, quote) => `${prefix}${quote}***${quote}`,
  );
  out = out.replace(/\b(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1***');
  out = out.replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)([^\s@/]+)(@)/gi, '$1***$3');
  out = out.replace(/("(?:password|passwd|token|secret|accessKey|secretKey)"\s*:\s*)"[^"]*"/gi, '$1"***"');
  // JWT（无 key 前缀时也能识别）
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '***JWT***');
  return out;
}

export function clipText(text, maxBytes = RAW_MAX_BYTES) {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) return { text, truncated: false, bytes: buf.length };
  const cut = buf.subarray(0, maxBytes).toString('utf8').replace(/\uFFFD+$/, '');
  return { text: cut, truncated: true, bytes: buf.length };
}

export function fmtBytes(n) {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
  return `${(n / 1024 / 1024).toFixed(2)}MB`;
}

function sleep(ms) {
  const sab = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(sab), 0, 0, ms);
}

/** 单写脚本 + 文件锁，避免并发工具调用交错（P1-9） */
export function withLock(taskDir, fn) {
  const lock = path.join(taskDir, '.evidence.lock');
  const start = Date.now();
  let held = false;
  while (Date.now() - start < LOCK_TIMEOUT_MS) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
      held = true;
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') break;
      try {
        const st = fs.statSync(lock);
        if (Date.now() - st.mtimeMs > 10000) {
          fs.unlinkSync(lock);
          continue;
        }
      } catch {
        continue;
      }
      sleep(25);
    }
  }
  if (!held) debug('锁等待超时，降级为无锁写入');
  try {
    return fn();
  } finally {
    if (held) {
      try {
        fs.unlinkSync(lock);
      } catch {
        /* ignore */
      }
    }
  }
}

export function readState(taskDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(taskDir, '.state.json'), 'utf8'));
  } catch {
    return {};
  }
}

export function writeState(taskDir, state) {
  fs.writeFileSync(path.join(taskDir, '.state.json'), `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

function lastIdFromFile(file) {
  try {
    const size = fs.statSync(file).size;
    const start = Math.max(0, size - 16384);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    let max = 0;
    for (const m of buf.toString('utf8').matchAll(/\[E(\d+)\]/g)) {
      const n = Number(m[1]);
      if (n > max) max = n;
    }
    return max;
  } catch {
    return 0;
  }
}

function rotateIfNeeded(evPath) {
  try {
    if (fs.statSync(evPath).size < ROTATE_BYTES) return false;
    fs.renameSync(evPath, path.join(path.dirname(evPath), `evidence-${fileStamp()}.md`));
    return true;
  } catch {
    return false;
  }
}

function lastIdFromRotated(taskDir) {
  let max = 0;
  try {
    for (const name of fs.readdirSync(taskDir)) {
      if (!/^evidence-\d+\.md$/.test(name)) continue;
      max = Math.max(max, lastIdFromFile(path.join(taskDir, name)));
    }
  } catch {
    /* ignore */
  }
  return max;
}

/** 追加一条证据：加锁分配 E-ID → 轮转检查 → 单次 append */
export function appendEvidence(taskDir, build) {
  return withLock(taskDir, () => {
    const evPath = path.join(taskDir, 'evidence.md');
    const rotated = rotateIfNeeded(evPath);
    const state = readState(taskDir);
    const id =
      Math.max(
        Number(state.lastEvidenceId) || 0,
        lastIdFromFile(evPath),
        lastIdFromRotated(taskDir),
      ) + 1;
    if (rotated || !fs.existsSync(evPath)) fs.writeFileSync(evPath, EVIDENCE_HEADER, 'utf8');
    const block = build(id);
    fs.appendFileSync(evPath, block.endsWith('\n') ? block : `${block}\n`, 'utf8');
    writeState(taskDir, { ...state, lastEvidenceId: id, updatedAt: new Date().toISOString() });
    return id;
  });
}

export function indentLines(text, prefix = '    ') {
  return text
    .split(/\r?\n/)
    .slice(0, 120)
    .map((line) => prefix + (line.length > LINE_MAX_CHARS ? `${line.slice(0, LINE_MAX_CHARS)}…` : line))
    .join('\n');
}

export function shrink(text, max = DISK_MAX_CHARS) {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.72);
  const tail = Math.floor(max * 0.18);
  const omitted = text.length - head - tail;
  return `${text.slice(0, head)}\n    …（中间省略 ${omitted} 字符）…\n${text.slice(-tail)}`;
}
