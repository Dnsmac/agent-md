#!/usr/bin/env node
// scripts/health.mjs — 一条命令判断"能不能开工"（FR-10）
// 检查：依赖 / 基座版本 / hooks 可执行 / settings 落点 / 账本 / 凭证变量 / shell
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, parseArgs, readVersion } from './generate.mjs';

const rows = [];

function add(level, name, detail) {
  rows.push({ level, name, detail });
}

function hasManagedBlock(file) {
  try {
    return fs.readFileSync(file, 'utf8').includes('<!-- BEGIN agent-base');
  } catch {
    return false;
  }
}

function runNode(file) {
  const res = spawnSync(process.execPath, [file], { input: '{}', encoding: 'utf8', timeout: 8000 });
  return { ok: res.status === 0, detail: res.error ? String(res.error.message) : `exit=${res.status}` };
}

function checkImports(file) {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const lines = text.split(/\r?\n/).filter((line) => line.trim().startsWith('@'));
  const missing = [];
  for (const line of lines) {
    let target = line.trim().slice(1).split(/\s/)[0];
    if (target.startsWith('~')) target = path.join(os.homedir(), target.slice(1));
    else if (!path.isAbsolute(target)) target = path.resolve(path.dirname(file), target);
    if (!fs.existsSync(target)) missing.push(target);
  }
  return { count: lines.length, missing };
}

function checkGlobal(baseHome, prefix) {
  const version = readVersion(baseHome);
  add(fs.existsSync(path.join(baseHome, 'AGENTS.md')) ? 'PASS' : 'FAIL', '通用层', path.join(baseHome, 'AGENTS.md'));
  add(
    fs.existsSync(path.join(baseHome, 'AGENTS.incident.md')) ? 'PASS' : 'WARN',
    '排障层',
    path.join(baseHome, 'AGENTS.incident.md'),
  );
  add(version === '0.0.0' ? 'FAIL' : 'PASS', '基座版本', version);
  const sourceVersion = readVersion(REPO_ROOT);
  add(
    sourceVersion === version ? 'PASS' : 'WARN',
    '版本同步',
    sourceVersion === version ? `${version}（源=安装）` : `安装 ${version} / 源 ${sourceVersion}，重跑 install`,
  );

  for (const hook of ['append-evidence.mjs', 'precompact-snapshot.mjs', 'guard-write.mjs']) {
    const file = path.join(baseHome, 'hooks', hook);
    if (!fs.existsSync(file)) {
      add('FAIL', 'hook', `缺少 ${file}`);
      continue;
    }
    const r = runNode(file);
    add(r.ok ? 'PASS' : 'FAIL', 'hook 可执行', `${hook} (${r.detail})`);
  }

  const settingsFile = path.join(prefix, '.claude', 'settings.json');
  let settings = null;
  try {
    settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  } catch {
    add('FAIL', 'settings.json', `${settingsFile} 不存在或不是合法 JSON`);
  }
  if (settings) {
    const text = JSON.stringify(settings);
    const hookOk = ['append-evidence.mjs', 'precompact-snapshot.mjs', 'guard-write.mjs'].every((h) => text.includes(h));
    add(hookOk ? 'PASS' : 'FAIL', 'hooks 已落 settings', hookOk ? 'PostToolUse/PreToolUse/PreCompact 已注册' : '未注册，重新跑 install');

    const missingTargets = [];
    for (const entries of Object.values(settings.hooks || {})) {
      for (const entry of entries || []) {
        for (const hook of entry.hooks || []) {
          for (const arg of hook.args || []) {
            if (/\.m?js$/i.test(arg) && !fs.existsSync(arg)) missingTargets.push(arg);
          }
          if (typeof hook.command === 'string' && /\.m?js$/i.test(hook.command) && !fs.existsSync(hook.command)) {
            missingTargets.push(hook.command);
          }
        }
      }
    }
    add(
      missingTargets.length ? 'FAIL' : 'PASS',
      'hooks 文件存在',
      missingTargets.length ? `缺少 ${missingTargets.join(', ')}` : '所有 hook 路径可解析',
    );

    const deny = settings.permissions?.deny || [];
    const denyOk = deny.includes('Bash(rm:*)') && deny.includes('Bash(curl:*)');
    add(denyOk ? 'PASS' : 'WARN', 'permissions 护栏', denyOk ? `${deny.length} 条 deny（护栏，非安全边界）` : 'deny 缺失或被覆盖');
  }

  const claudeFile = path.join(prefix, '.claude', 'CLAUDE.md');
  add(hasManagedBlock(claudeFile) ? 'PASS' : 'WARN', 'L0 已导入会话', claudeFile);
  const imports = checkImports(claudeFile);
  if (imports) {
    add(
      imports.missing.length ? 'FAIL' : 'PASS',
      'L0 导入可解析',
      imports.missing.length ? `找不到 ${imports.missing.join(', ')}` : `${imports.count} 个 @ 导入`,
    );
  }
}

function checkProject(projectDir) {
  if (path.resolve(projectDir) === path.resolve(REPO_ROOT)) {
    add('SKIP', '项目层', '当前是基座仓自身，跳过 L1/L2 检查');
    return;
  }
  const claude = path.join(projectDir, 'CLAUDE.md');
  add(hasManagedBlock(claude) ? 'PASS' : 'WARN', '项目 CLAUDE.md', claude);
  const imports = checkImports(claude);
  if (imports) {
    add(
      imports.missing.length ? 'FAIL' : 'PASS',
      '项目导入可解析',
      imports.missing.length ? `找不到 ${imports.missing.join(', ')}` : `${imports.count} 个 @ 导入`,
    );
  }
  const agents = path.join(projectDir, 'AGENTS.md');
  if (!fs.existsSync(agents)) {
    add('WARN', '项目差异层', '缺少 AGENTS.md（L1/L2，≤30 行）');
  } else {
    const text = fs.readFileSync(agents, 'utf8');
    const lines = text.split(/\r?\n/).filter(Boolean).length;
    add(lines <= 30 ? 'PASS' : 'WARN', '项目差异层', `AGENTS.md ${lines} 行（约束 ≤30 行）`);
    add(
      text.includes('L1 默认义务') ? 'PASS' : 'WARN',
      'L1 核心',
      text.includes('L1 默认义务') ? '项目 AGENTS.md 自包含' : '缺少 L1 核心，重跑 generate --scope project',
    );
    add(!/password\s*[:=]\s*[^\s<]/i.test(text) ? 'PASS' : 'FAIL', '无明文凭证', 'AGENTS.md 只写变量名');
  }

  const tasksDir = path.join(projectDir, 'tasks');
  let active = '';
  try {
    active = fs.readFileSync(path.join(tasksDir, '.active'), 'utf8').trim();
  } catch {
    /* none */
  }
  if (!active) {
    add('WARN', '账本', '没有活动任务，运行 task.mjs open <短名>');
    return;
  }
  const taskDir = path.join(tasksDir, active);
  const missing = ['context.md', 'hypotheses.md', 'evidence.md', 'decisions.md'].filter((f) => !fs.existsSync(path.join(taskDir, f)));
  add(missing.length ? 'FAIL' : 'PASS', '账本文件', missing.length ? `缺少 ${missing.join(', ')}` : active);
  const evFile = path.join(taskDir, 'evidence.md');
  if (fs.existsSync(evFile)) {
    const size = fs.statSync(evFile).size;
    let maxId = 0;
    for (const m of fs.readFileSync(evFile, 'utf8').matchAll(/\[E(\d+)\]/g)) maxId = Math.max(maxId, Number(m[1]));
    add(size < 5 * 1024 * 1024 ? 'PASS' : 'WARN', '证据轮转', `${maxId} 条 / ${(size / 1024).toFixed(1)}KB（阈值 5MB）`);
  }
}

function checkEnv() {
  const vars = ['DIAG_MYSQL_USER', 'DIAG_MYSQL_PASSWORD', 'DIAG_REDIS_PASSWORD', 'KUBECONFIG'];
  for (const name of vars) {
    add(process.env[name] ? 'PASS' : 'SKIP', '凭证变量', `${name} ${process.env[name] ? '已设置（值不显示）' : '未设置'}`);
  }
  const shell = spawnSync(process.platform === 'win32' ? 'bash' : 'sh', ['-c', 'echo ok'], { encoding: 'utf8' });
  add(shell.status === 0 ? 'PASS' : 'WARN', 'shell', process.platform === 'win32' ? 'bash 可用（hooks 用 exec form，不依赖 shell）' : 'sh 可用');
  const rulesync = spawnSync('rulesync', ['--version'], { encoding: 'utf8' });
  add('SKIP', 'rulesync', rulesync.status === 0 ? '已安装（可选后端）' : '未安装（内置生成器，离线可用）');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const prefix = args.prefix ? path.resolve(args.prefix) : os.homedir();
  const baseHome = args['base-home'] ? path.resolve(args['base-home']) : process.env.AGENT_BASE_HOME || path.join(prefix, '.agent-base');
  const projectDir = args.project ? path.resolve(args.project) : process.cwd();

  const major = Number(process.versions.node.split('.')[0]);
  add(major >= 18 ? 'PASS' : 'FAIL', 'node', `${process.versions.node}（需要 >=18，本机无 jq 也可用）`);
  add(fs.existsSync(baseHome) ? 'PASS' : 'FAIL', '基座目录', baseHome);
  checkGlobal(baseHome, prefix);
  checkProject(projectDir);
  checkEnv();

  const width = Math.max(...rows.map((r) => r.name.length));
  process.stdout.write(`agent-base health · 基座 ${readVersion(baseHome)} · 项目 ${projectDir}\n\n`);
  for (const r of rows) process.stdout.write(`  ${r.level.padEnd(5)} ${r.name.padEnd(width)}  ${r.detail}\n`);
  const fails = rows.filter((r) => r.level === 'FAIL').length;
  const warns = rows.filter((r) => r.level === 'WARN').length;
  process.stdout.write(`\n结论：${fails ? '不能开工' : warns ? '可开工（有告警）' : '可开工'} · FAIL ${fails} / WARN ${warns} / 共 ${rows.length} 项\n`);
  if (args.json) process.stdout.write(`${JSON.stringify(rows)}\n`);
  return fails ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}

export { REPO_ROOT };
