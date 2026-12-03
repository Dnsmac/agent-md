// hooks/guard-write.mjs — PreToolUse 二次校验（纵深防御，不宣称绝对安全）
// 输出 hookSpecificOutput.permissionDecision：deny 拦截、ask 转人工确认。
// 真正的安全边界仍是只读账号 / RBAC / 网络 ACL。
//
// 规则按「首个程序 token」分派，避免把 git commit 信息、grep 模式里的
// curl/drop table 等文字误判成真实命令（P0-4）。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { debug, parseHookInput, readStdin } from './_lib.mjs';

const MAX_SNIPPET = 100;

const DENY_PROGRAMS = new Set([
  'rm',
  'rmdir',
  'dd',
  'shutdown',
  'reboot',
  'sudo',
  'format',
  'mkfs',
  'source',
  'eval',
]);
const ASK_PROGRAMS = new Set(['docker', 'docker-compose']);
const INTERPRETERS = new Set(['node', 'nodejs', 'python', 'python3', 'perl', 'ruby', 'php']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'powershell', 'pwsh', 'cmd']);
const SQL_CLIENTS = new Set(['mysql', 'psql', 'dm', 'disql']);
const READERS = new Set(['cat', 'head', 'tail', 'less', 'more', 'grep', 'strings', 'awk', 'sed', 'cut', 'sort', 'uniq']);

const SENSITIVE_PATH =
  /(?:^|[\s"'=:@\\/])(?:\.env(?:\.[\w.-]*)?|id_rsa[\w.-]*|id_ed25519[\w.-]*|[\w.-]+\.(?:pem|key|p12|pfx)|credentials|kubeconfig|\.npmrc)(?:$|[\s"',;\\/])/i;
const SENSITIVE_DIR = /(?:^|[\\/])secrets[\\/]/i;

const SQL_WRITE =
  /\b(?:drop\s+(?:database|table|index)|truncate\s+table|delete\s+from|insert\s+into|update\s+[\w.`"[\]]+\s+set|alter\s+table|create\s+(?:table|database|user|index)|grant\s+|revoke\s+|replace\s+into|rename\s+table|load\s+data)\b/i;
const SQL_DESTRUCTIVE = /\b(?:drop\s+(?:database|table)|truncate\s+table)\b/i;

const REDIS_DESTRUCTIVE = /^(?:FLUSHALL|FLUSHDB|SHUTDOWN|MONITOR|CONFIG|DEBUG|KEYS)$/i;
const REDIS_WRITE =
  /^(?:SET|MSET|MSETNX|SETNX|SETEX|PSETEX|APPEND|DEL|UNLINK|RENAME|RENAMENX|MOVE|COPY|EXPIRE|PEXPIRE|EXPIREAT|PEXPIREAT|PERSIST|LPUSH|RPUSH|LPOP|RPOP|LSET|LREM|HSET|HMSET|HDEL|HINCRBY|SADD|SREM|SPOP|ZADD|ZREM|ZINCRBY|XADD|XDEL|INCR|DECR|INCRBY|DECRBY|FLUSHALL|FLUSHDB|CONFIG|SHUTDOWN|MONITOR|KEYS|EVAL|EVALSHA|FCALL|SCRIPT|RESTORE|MIGRATE|CLIENT|DEBUG)$/i;

function tokenize(text) {
  const out = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < text.length) {
        cur += text[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
        continue;
      }
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) {
        out.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (quote) return null; // 引号不闭合：无法可靠解析
  if (cur) out.push(cur);
  return out;
}

/** 按 shell 操作符切段；不处理 $()/反引号，视为后续命令的一部分（保守）。 */
function splitSegments(command) {
  const segments = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && quote === '"' && i + 1 < command.length) {
        cur += command[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if ((ch === '&' && command[i + 1] === '&') || (ch === '|' && command[i + 1] === '|')) {
      segments.push(cur.trim());
      cur = '';
      i += 1;
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '\n') {
      segments.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  segments.push(cur.trim());
  return segments.filter(Boolean);
}

function programOf(segment) {
  const tokens = tokenize(segment);
  if (!tokens || !tokens.length) return null;
  let i = 0;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i += 1;
  if (tokens[i] === 'env') {
    i += 1;
    while (i < tokens.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]) || tokens[i].startsWith('-'))) i += 1;
  }
  if (tokens[i] === 'command' || tokens[i] === 'builtin' || tokens[i] === 'exec' || tokens[i] === 'nohup') i += 1;
  if (i >= tokens.length) return null;
  const program = path.basename(tokens[i]).toLowerCase();
  return { program, args: tokens.slice(i + 1), tokens };
}

function withoutQuoted(text) {
  return String(text || '').replace(/"[^"]*"|'[^']*'/g, '""');
}

/** 返回第一个非 /dev/null 的写重定向目标；没有则 null。 */
function writeRedirectTarget(segment) {
  const text = withoutQuoted(segment);
  const re = /(?:^|[^0-9<])(?:>>?)(?!<)\s*([^\s;|&]+)/g;
  let m;
  while ((m = re.exec(text))) {
    const target = m[1];
    if (!target || target.startsWith('&')) continue;
    if (/^(?:\/dev\/null|nul|\$null)$/i.test(target)) continue;
    return target;
  }
  return null;
}

function snippet(text) {
  const oneLine = String(text || '').replace(/\s+/g, ' ').trim();
  return oneLine.length > MAX_SNIPPET ? `${oneLine.slice(0, MAX_SNIPPET)}…` : oneLine;
}

function decision(kind, reason, command) {
  return {
    kind,
    reason: `agent-base 护栏（可绕过，非安全边界）：${reason} → ${snippet(command)}`,
  };
}

function checkSegment(segment) {
  const parsed = programOf(segment);
  if (!parsed) return null;
  const { program, args, tokens } = parsed;

  if (DENY_PROGRAMS.has(program) || program.startsWith('mkfs.')) {
    return decision('deny', `破坏性命令 ${program}`, segment);
  }
  if (program === 'curl' || program === 'wget') {
    return decision('deny', '通用下载/请求通道已禁用（可能 POST 到 ES/K8s API 写数据）', segment);
  }
  if (SHELLS.has(program) && args.some((a) => /^(?:-c|\/c|-command|-encodedcommand)$/i.test(a))) {
    return decision('deny', '命令拼接/求值', segment);
  }
  if (INTERPRETERS.has(program) && args.some((a) => /^(?:-e|-c|--eval|-r)$/i.test(a))) {
    return decision('ask', '解释器内联代码（可绕过文本规则，需人工确认）', segment);
  }
  if (program === 'find' && args.some((a) => /^(?:-exec|-execdir|-ok|-okdir|-delete)$/i.test(a))) {
    return decision('ask', 'find 执行/删除', segment);
  }
  if (program === 'xargs' && args.some((a) => /(?:rm|mv|dd|sh|bash|node|python|curl|wget)/i.test(a))) {
    return decision('ask', 'xargs 管道执行', segment);
  }
  if (program === 'git') {
    const sub = (args[0] || '').toLowerCase();
    const hardReset = sub === 'reset' && args.includes('--hard');
    const checkoutDash = sub === 'checkout' && args.includes('--');
    if (['push', 'rebase', 'clean'].includes(sub) || hardReset || checkoutDash) {
      return decision('ask', 'Git 写历史/推送', segment);
    }
  }
  if (program === 'kubectl') {
    const sub = (args[0] || '').toLowerCase();
    if (
      ['delete', 'apply', 'replace', 'edit', 'patch', 'scale', 'rollout', 'drain', 'cordon', 'taint', 'label', 'annotate', 'exec', 'cp', 'create', 'run', 'expose', 'set'].includes(
        sub,
      )
    ) {
      return decision('ask', 'K8s 写操作/进入容器', segment);
    }
    if (sub === 'get' && args.some((a) => /^(?:secret|secrets)$/i.test(a))) {
      return decision('deny', '读取 Secret 明文', segment);
    }
    if (sub === 'config' && (args[1] || '').toLowerCase() === 'view') {
      return decision('ask', 'kubeconfig 可能含凭证', segment);
    }
  }
  if (program === 'redis-cli') {
    if (args.some((a) => REDIS_DESTRUCTIVE.test(a))) {
      return decision('deny', 'Redis 清库/危险命令', segment);
    }
    if (args.some((a) => REDIS_WRITE.test(a)) || args.some((a) => /^--eval$/i.test(a))) {
      return decision('ask', 'Redis 写/危险命令', segment);
    }
  }
  if (SQL_CLIENTS.has(program)) {
    const sql = args.join(' ');
    if (SQL_DESTRUCTIVE.test(sql)) return decision('deny', '不可回滚的 DB 破坏语句', segment);
    if (SQL_WRITE.test(sql)) return decision('ask', 'DB 写/授权语句', segment);
    if (args.some((a) => a === '<' || a.startsWith('<'))) {
      return decision('ask', '从文件执行 SQL（内容不可见）', segment);
    }
  }
  if (ASK_PROGRAMS.has(program)) return decision('ask', '容器写操作', segment);
  if (program === 'chmod' && args.includes('777')) return decision('ask', '权限扩大', segment);
  if (program === 'chown' && args.some((a) => /^-R$/.test(a))) return decision('ask', '权限扩大', segment);
  if (['kill', 'pkill', 'killall'].includes(program) && args.includes('-9')) {
    return decision('ask', '强杀进程', segment);
  }
  if (READERS.has(program) && (SENSITIVE_PATH.test(segment) || SENSITIVE_DIR.test(segment))) {
    return decision('ask', '读取凭证/密钥文件', segment);
  }
  return null;
}

function checkBash(command) {
  const text = String(command || '');
  if (!text.trim()) return null;
  let worst = null;
  for (const segment of splitSegments(text)) {
    const hit = checkSegment(segment);
    if (hit) {
      if (!worst || (hit.kind === 'deny' && worst.kind !== 'deny')) worst = hit;
    }
    const redirect = writeRedirectTarget(segment);
    if (redirect) {
      const hitRedirect = decision('ask', `写/覆盖文件 ${redirect}`, segment);
      if (!worst || worst.kind !== 'deny') worst = hitRedirect;
    }
  }
  return worst;
}

const SENSITIVE_FILE =
  /(?:^|[\\/])(?:\.env(?:\.[^\\/]*)?|id_rsa[^\\/]*|id_ed25519[^\\/]*|.*\.(?:pem|key|p12|pfx)|credentials(?:\.[^\\/]*)?|kubeconfig|\.npmrc|secrets(?:[\\/].*)?)$/i;

function checkFileWrite(tool, input) {
  const file = String(input?.file_path || input?.notebook_path || '');
  if (!file) return null;
  if (tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit' || tool === 'NotebookEdit') {
    if (SENSITIVE_FILE.test(file)) {
      return decision('ask', '写入凭证/密钥类文件需要人工确认', file);
    }
  }
  return null;
}

async function main() {
  const input = parseHookInput(await readStdin());
  if (!input?.tool_name) return;
  const decisionResult =
    input.tool_name === 'Bash'
      ? checkBash(input.tool_input?.command)
      : checkFileWrite(input.tool_name, input.tool_input);
  if (!decisionResult) return;
  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: decisionResult.kind,
        permissionDecisionReason: decisionResult.reason,
      },
    })}\n`,
  );
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  main().catch((err) => {
    // 护栏失败不阻塞会话（安全边界在只读账号/RBAC），但必须可见
    debug(`guard-write 失败：${err?.stack || err}`);
    process.exitCode = 0;
  });
}

export { checkBash, splitSegments, tokenize };