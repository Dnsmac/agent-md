// hooks/append-evidence.mjs — PostToolUse：读 stdin JSON，截断/脱敏后追加 evidence.md
// 覆盖 Bash/Read/Grep/Glob/WebFetch/WebSearch/Task/mcp__*（P1-8），无账本时静默退出（全局安装不干扰无关项目）
import path from 'node:path';
import {
  appendEvidence,
  clipText,
  debug,
  findTaskDir,
  fmtBytes,
  indentLines,
  parseHookInput,
  readStdin,
  redact,
  shrink,
  stamp,
} from './_lib.mjs';

function safeJson(value, max = 300) {
  try {
    const text = JSON.stringify(value);
    if (!text) return '';
    return text.length > max ? `${text.slice(0, max)}…` : text;
  } catch {
    return '';
  }
}

function describeTarget(tool, input) {
  if (!input || typeof input !== 'object') return String(input ?? '');
  const direct =
    input.command ??
    input.file_path ??
    input.notebook_path ??
    input.path ??
    input.url ??
    input.pattern ??
    input.query ??
    input.description;
  if (typeof direct === 'string' && direct) {
    const extra = tool === 'Grep' && typeof input.path === 'string' ? `  (path=${input.path})` : '';
    return direct + extra;
  }
  if (tool.startsWith('mcp__')) return safeJson(input);
  return safeJson(input);
}

function extractOutput(response) {
  if (response === null || response === undefined) return '';
  if (typeof response === 'string') return response;
  if (typeof response !== 'object') return String(response);
  const parts = [];
  for (const key of ['stdout', 'stderr', 'output', 'content', 'text', 'result', 'error', 'message']) {
    const value = response[key];
    if (typeof value === 'string' && value.trim()) parts.push(value);
    else if (Array.isArray(value)) {
      const text = value
        .map((item) => (typeof item === 'string' ? item : item?.text ?? ''))
        .filter(Boolean)
        .join('\n');
      if (text.trim()) parts.push(text);
    }
  }
  if (parts.length) return parts.join('\n');
  return safeJson(response, 2000);
}

function buildEntry(input) {
  const tool = input.tool_name || 'tool';
  const target = describeTarget(tool, input.tool_input).replace(/\s+/g, ' ').slice(0, 300);
  const raw = extractOutput(input.tool_response);
  const clipped = clipText(redact(raw));

  return (id) => {
    const head = `\n[E${id}] ${stamp()} · ${tool}`;
    const cmdLine = `\n  cmd: ${target || '(无)'}`;
    let outLine = '\n  out: (空)';
    let body = '';
    if (clipped.text.trim()) {
      const note = clipped.truncated
        ? `(已截断，原始 ${fmtBytes(clipped.bytes)}，保留 ${(Math.min(clipped.bytes, 8192) / 1024).toFixed(1)}KB)`
        : `(${fmtBytes(clipped.bytes)})`;
      outLine = `\n  out: ${note}`;
      body = `\n${indentLines(clipped.text)}`;
    }
    return shrink(`${head}${cmdLine}${outLine}${body}`, 3500) + '\n';
  };
}

async function main() {
  const input = parseHookInput(await readStdin());
  if (!input || !input.tool_name) return;
  const taskDir = findTaskDir(input);
  if (!taskDir) {
    debug(`无活动账本，跳过（cwd=${input.cwd || process.cwd()}）`);
    return;
  }
  const make = buildEntry(input);
  const id = appendEvidence(taskDir, make);
  debug(`E${id} → ${path.join(taskDir, 'evidence.md')}`);
}

main().catch((err) => {
  // 取证失败不能阻塞会话：只报错，退出码保持 0
  debug(`append-evidence 失败：${err?.stack || err}`);
  process.exitCode = 0;
});
