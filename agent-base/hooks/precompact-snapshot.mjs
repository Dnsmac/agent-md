// hooks/precompact-snapshot.mjs — PreCompact：按 transcript_path 落真实快照（P0-3）
import fs from 'node:fs';
import path from 'node:path';
import {
  appendEvidence,
  debug,
  findTaskDir,
  fmtBytes,
  parseHookInput,
  readStdin,
  stamp,
} from './_lib.mjs';

async function main() {
  const input = parseHookInput(await readStdin());
  if (!input) return;
  const taskDir = findTaskDir(input);
  if (!taskDir) {
    debug('无活动账本，跳过压缩快照');
    return;
  }

  const src = input.transcript_path || input.agent_transcript_path;
  if (!src || !fs.existsSync(src)) {
    debug(`transcript 不存在：${src || '(空)'}`);
    return;
  }

  const MAX_SNAPSHOT = 50 * 1024 * 1024; // 50MB，避免压缩时复制超大 transcript 卡住会话
  const name = `compact-${Date.now()}.jsonl`;
  const dest = path.join(taskDir, name);
  const srcSize = fs.statSync(src).size;
  if (srcSize > MAX_SNAPSHOT) {
    const fd = fs.openSync(src, 'r');
    const buf = Buffer.alloc(MAX_SNAPSHOT);
    fs.readSync(fd, buf, 0, MAX_SNAPSHOT, srcSize - MAX_SNAPSHOT);
    fs.closeSync(fd);
    fs.writeFileSync(dest, buf);
  } else {
    fs.copyFileSync(src, dest);
  }
  const size = fs.statSync(dest).size;
  const note = srcSize > MAX_SNAPSHOT ? `，原 ${fmtBytes(srcSize)} 仅保留尾部` : '';

  appendEvidence(
    taskDir,
    (id) =>
      `\n[E${id}] ${stamp()} · PreCompact` +
      `\n  anchor: ${name} (${fmtBytes(size)}${note})` +
      `\n  trigger: ${input.trigger || 'auto'}` +
      `\n  用途: 压缩前完整快照，恢复时读该文件尾部还原假设与已排除项\n`,
  );
  debug(`快照落盘：${dest}`);
}

main().catch((err) => {
  debug(`precompact-snapshot 失败：${err?.stack || err}`);
  process.exitCode = 0;
});
