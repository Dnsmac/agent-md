#!/usr/bin/env node
// scripts/task.mjs — 任务账本生命周期：open / use / status / close / prune
// 任务 ID = 日期-短名-4 位随机后缀（同日同名不冲突，P1-10）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from './generate.mjs';

const TEMPLATE_FILES = ['context.md', 'hypotheses.md', 'evidence.md', 'decisions.md', 'conclusion.md'];

function log(line = '') {
  process.stdout.write(`${line}\n`);
}

function dateStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function rand4() {
  return Math.random().toString(16).slice(2, 6).padEnd(4, '0');
}

function resolveRoot(start) {
  let dir = path.resolve(start);
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(dir, 'tasks')) || fs.existsSync(path.join(dir, '.git'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(start);
}

function templateDir(root) {
  const local = path.join(root, 'tasks', '_template');
  if (fs.existsSync(local)) return local;
  const base = process.env.AGENT_BASE_HOME || path.join(process.env.USERPROFILE || process.env.HOME || '', '.agent-base');
  return path.join(base, 'tasks', '_template');
}

function readActive(root) {
  try {
    return fs.readFileSync(path.join(root, 'tasks', '.active'), 'utf8').trim();
  } catch {
    return '';
  }
}

function setActive(root, id) {
  const file = path.join(root, 'tasks', '.active');
  if (id) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${id}\n`, 'utf8');
  } else if (fs.existsSync(file)) {
    fs.rmSync(file);
  }
}

function taskDirs(root) {
  const dir = path.join(root, 'tasks');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => !name.startsWith('.') && !name.startsWith('_'))
    .map((name) => path.join(dir, name))
    .filter((p) => fs.statSync(p).isDirectory())
    .sort();
}

function maxEvidenceId(taskDir) {
  try {
    const text = fs.readFileSync(path.join(taskDir, 'evidence.md'), 'utf8');
    let max = 0;
    for (const m of text.matchAll(/\[E(\d+)\]/g)) max = Math.max(max, Number(m[1]));
    return max;
  } catch {
    return 0;
  }
}

function countMatches(text, re) {
  return [...text.matchAll(re)].length;
}

function metrics(root, taskDir) {
  const evText = fs.existsSync(path.join(taskDir, 'evidence.md')) ? fs.readFileSync(path.join(taskDir, 'evidence.md'), 'utf8') : '';
  const decText = fs.existsSync(path.join(taskDir, 'decisions.md')) ? fs.readFileSync(path.join(taskDir, 'decisions.md'), 'utf8') : '';
  const hypText = fs.existsSync(path.join(taskDir, 'hypotheses.md')) ? fs.readFileSync(path.join(taskDir, 'hypotheses.md'), 'utf8') : '';
  const conText = fs.existsSync(path.join(taskDir, 'conclusion.md')) ? fs.readFileSync(path.join(taskDir, 'conclusion.md'), 'utf8') : '';
  let state = {};
  try {
    state = JSON.parse(fs.readFileSync(path.join(taskDir, '.state.json'), 'utf8'));
  } catch {
    /* ignore */
  }
  const evCount = maxEvidenceId(taskDir);
  const authCount = new Set([...decText.matchAll(/\[A(\d+)\]/g)].map((m) => m[1])).size;
  const hypCount = countMatches(hypText, /^\|\s*H\d+/gm);
  const refs = [...conText.matchAll(/E(\d+)/g)].map((m) => Number(m[1]));
  const validRefs = refs.filter((n) => n > 0 && n <= evCount);
  const refRate = refs.length ? `${Math.round((new Set(validRefs).size / new Set(refs).size) * 100)}%` : 'n/a';
  const started = state.createdAt ? new Date(state.createdAt).getTime() : fs.statSync(taskDir).birthtimeMs;
  const hours = ((Date.now() - started) / 3600000).toFixed(1);
  return {
    id: path.basename(taskDir),
    evCount,
    authCount,
    hypCount,
    refRate,
    hours,
    active: readActive(root) === path.basename(taskDir),
  };
}

function cmdOpen(args) {
  const slug = String(args._[1] || 'task').trim().toLowerCase().replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '') || 'task';
  const root = resolveRoot(args.dir || process.cwd());
  const id = `${dateStamp()}-${slug}-${rand4()}`;
  const dir = path.join(root, 'tasks', id);
  if (fs.existsSync(dir)) throw new Error(`任务已存在：${id}`);
  const tpl = templateDir(root);
  const missing = TEMPLATE_FILES.filter((file) => !fs.existsSync(path.join(tpl, file)));
  if (missing.length) {
    throw new Error(`任务模板缺失：${tpl}（缺少 ${missing.join(', ')}）；请先运行 install 或 generate --scope project`);
  }
  fs.mkdirSync(dir, { recursive: true });
  for (const file of TEMPLATE_FILES) {
    fs.copyFileSync(path.join(tpl, file), path.join(dir, file));
  }
  fs.writeFileSync(
    path.join(dir, '.state.json'),
    `${JSON.stringify({ createdAt: new Date().toISOString(), lastEvidenceId: 0 }, null, 2)}\n`,
    'utf8',
  );
  setActive(root, id);
  log(`任务已创建：${dir}`);
  log(`当前任务：${id}`);
  log('下一步：填 context.md → 只读取证（证据由 hook 自动落盘）');
  return 0;
}

function cmdUse(args) {
  const id = args._[1];
  const root = resolveRoot(args.dir || process.cwd());
  if (!id) throw new Error('用法：task.mjs use <task-id>');
  const dir = path.join(root, 'tasks', id);
  if (!fs.existsSync(dir)) throw new Error(`任务不存在：${id}`);
  setActive(root, id);
  log(`当前任务切换为：${id}`);
  return 0;
}

function cmdStatus(args) {
  const root = resolveRoot(args.dir || process.cwd());
  const tasks = taskDirs(root);
  if (!tasks.length) {
    log(`没有任务账本：${path.join(root, 'tasks')}`);
    return 0;
  }
  log(`任务账本：${path.join(root, 'tasks')}`);
  log('');
  log('  状态 任务 ID                                    证据  授权  假设  引用率  耗时(h)');
  for (const dir of tasks) {
    const m = metrics(root, dir);
    log(
      `  ${(m.active ? '*' : ' ').padEnd(4)} ${m.id.padEnd(42)} ${String(m.evCount).padEnd(5)} ${String(m.authCount).padEnd(5)} ${String(m.hypCount).padEnd(5)} ${m.refRate.padEnd(7)} ${m.hours}`,
    );
  }
  return 0;
}

function cmdClose(args) {
  const root = resolveRoot(args.dir || process.cwd());
  const id = readActive(root);
  if (!id) throw new Error('没有活动任务（tasks/.active 为空），先 task.mjs open 或 task.mjs use <id>');
  const dir = path.join(root, 'tasks', id);
  const conFile = path.join(dir, 'conclusion.md');
  if (!fs.existsSync(conFile)) {
    const tpl = path.join(templateDir(root), 'conclusion.md');
    fs.copyFileSync(tpl, conFile);
  }
  const m = metrics(root, dir);
  const line = `- 指标：耗时 ${m.hours}h / 证据 ${m.evCount} 条 / 授权 ${m.authCount} 次 / 证据引用率 ${m.refRate}`;
  const text = fs.readFileSync(conFile, 'utf8');
  const next = /^- 指标：.*$/m.test(text) ? text.replace(/^- 指标：.*$/m, line) : `${text.trimEnd()}\n${line}\n`;
  fs.writeFileSync(conFile, next, 'utf8');

  const indexFile = path.join(root, 'tasks', 'INDEX.md');
  const row = `| ${id} | closed | - | ${m.evCount} | 见 conclusion.md | ${localNow()} |`;
  const header = '# 任务索引\n\n| 任务 ID | 状态 | 假设(open) | 证据 | 结论 | 更新 |\n|---|---|---|---|---|---|\n';
  if (fs.existsSync(indexFile)) {
    let text = fs.readFileSync(indexFile, 'utf8');
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`^\\|\\s*${escaped}\\s*\\|.*$`, 'm');
    text = re.test(text) ? text.replace(re, row) : `${text.trimEnd()}\n${row}\n`;
    fs.writeFileSync(indexFile, text, 'utf8');
  } else {
    fs.writeFileSync(indexFile, `${header}${row}\n`, 'utf8');
  }

  setActive(root, '');
  log(`已结项：${id}`);
  log(`  结论：${conFile}`);
  log(`  ${line}`);
  log('  提醒：把稳定结论回流到项目 AGENTS.md（本项目差异层），否则下次仍会重跑。');
  return 0;
}

function localNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function latestMtime(dir) {
  let max = 0;
  for (const name of fs.readdirSync(dir)) {
    try {
      max = Math.max(max, fs.statSync(path.join(dir, name)).mtimeMs);
    } catch {
      /* 忽略单文件失败 */
    }
  }
  return max || fs.statSync(dir).mtimeMs;
}

function cmdPrune(args) {
  const root = resolveRoot(args.dir || process.cwd());
  const days = Number(args.days || 90);
  const cutoff = Date.now() - days * 24 * 3600 * 1000;
  const archive = path.join(root, 'tasks', '_archive');
  let n = 0;
  for (const dir of taskDirs(root)) {
    // 目录 mtime 不随 evidence.md 追加变化，取任务内文件的最大 mtime
    if (latestMtime(dir) > cutoff) continue;
    if (args.delete) {
      fs.rmSync(dir, { recursive: true, force: true });
      log(`  已删除 ${path.basename(dir)}`);
    } else {
      fs.mkdirSync(archive, { recursive: true });
      fs.renameSync(dir, path.join(archive, path.basename(dir)));
      log(`  已归档 ${path.basename(dir)} → tasks/_archive/`);
    }
    n += 1;
  }
  log(`共处理 ${n} 个超过 ${days} 天的任务（含商户数据的任务建议 --days 30）`);
  return 0;
}

function cmdPromote(args) {
  const root = resolveRoot(args.dir || process.cwd());
  const id = args._[1] || readActive(root);
  if (!id) throw new Error('没有活动任务；用法：task.mjs promote <task-id> [--dir <项目>]');
  const conclusion = path.join(root, 'tasks', id, 'conclusion.md');
  if (!fs.existsSync(conclusion)) throw new Error(`结项文件不存在：${conclusion}（先 task.mjs close）`);
  const text = fs.readFileSync(conclusion, 'utf8');
  const pick = (re) => {
    const m = text.match(re);
    return m ? m[1].trim() : '';
  };
  const rootCause = pick(/^-\s*根因[：:]\s*(.+)$/m) || '见 conclusion.md';
  const evidence = pick(/^-\s*证据[：:]\s*(.+)$/m);
  const block = [
    `<!-- agent-base:promoted ${id} -->`,
    `## 已结论：${id}（${localNow()}）`,
    `- 根因：${rootCause}`,
    evidence ? `- 证据：${evidence}` : '',
    '<!-- /agent-base:promoted -->',
  ]
    .filter(Boolean)
    .join('\n');
  const agents = path.join(root, 'AGENTS.md');
  const prev = fs.existsSync(agents) ? fs.readFileSync(agents, 'utf8') : '# 项目差异层\n';
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`<!-- agent-base:promoted ${escaped} -->[\\s\\S]*?<!-- /agent-base:promoted -->`);
  const next = re.test(prev) ? prev.replace(re, block) : `${prev.trimEnd()}\n\n${block}\n`;
  fs.writeFileSync(agents, next, 'utf8');
  log(`已回流结论到：${agents}`);
  return 0;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0] || 'status';
  const handlers = { open: cmdOpen, use: cmdUse, status: cmdStatus, close: cmdClose, prune: cmdPrune, promote: cmdPromote };
  const handler = handlers[cmd];
  if (!handler) {
    log(`未知命令：${cmd}（open / use / status / close / prune / promote）`);
    return 1;
  }
  return handler(args);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exit(main());
  } catch (err) {
    process.stderr.write(`${err?.message || err}\n`);
    process.exit(1);
  }
}
