#!/usr/bin/env node
// scripts/install.mjs — 安装 / 升级 / 回滚 / 卸载（带备份，生成物可识别可删除）
// 用法：
//   node scripts/install.mjs install [--global] [--project <dir>] [--prefix <home>] [--with-hooks]
//   node scripts/install.mjs uninstall [--global] [--project <dir>] [--prefix <home>] [--keep]
//   node scripts/install.mjs rollback [--prefix <home>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REPO_ROOT,
  buildManagedSettings,
  generate,
  parseArgs,
  readVersion,
  removeManagedBlock,
  stripManaged,
} from './generate.mjs';

const COPY_ITEMS = ['VERSION', 'CHANGELOG.md', 'README.md', 'package.json', '.rulesync', 'hooks', 'tasks', 'templates', 'compat', 'mcp', 'provision', 'scripts', 'tests'];

// 0.2.0 曾放行、0.2.1 已移除的条目。旧安装没有 install.json 时，用这份清单做一次性迁移。
const LEGACY_ALLOW_0_2_0 = [
  'Bash(cat:*)',
  'Bash(head:*)',
  'Bash(tail:*)',
  'Bash(grep:*)',
  'Bash(find:*)',
  'Bash(node:*)',
  'Bash(git show:*)',
  'Bash(kubectl config view:*)',
];

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function log(line = '') {
  process.stdout.write(`${line}\n`);
}

function checkDeps() {
  const major = Number(process.versions.node.split('.')[0]);
  const rows = [
    { name: 'node', ok: major >= 18, detail: process.versions.node, need: '>=18' },
    { name: 'git', ok: true, detail: '可选（版本化/回滚记录）', need: 'optional' },
    { name: 'rulesync', ok: true, detail: '可选（本生成器离线自带，不需要它）', need: 'optional' },
  ];
  log('依赖检查：');
  for (const row of rows) log(`  ${row.ok ? 'OK  ' : 'FAIL'} ${row.name.padEnd(9)} ${row.detail} (${row.need})`);
  if (major < 18) throw new Error(`Node 版本过低：${process.versions.node}，需要 >= 18`);
}

function copyBase(srcDir, baseHome) {
  if (path.resolve(srcDir) === path.resolve(baseHome)) {
    log(`基座即安装目录，跳过复制：${baseHome}`);
    return;
  }
  fs.mkdirSync(baseHome, { recursive: true });
  for (const item of COPY_ITEMS) {
    const src = path.join(srcDir, item);
    if (!fs.existsSync(src)) continue;
    fs.cpSync(src, path.join(baseHome, item), { recursive: true });
  }
  log(`已安装基座文件 → ${baseHome}`);
}

function snapshot(files, backupRoot) {
  fs.mkdirSync(backupRoot, { recursive: true });
  const metaFile = path.join(backupRoot, 'targets.json');
  let meta = { targets: {}, absent: [], at: new Date().toISOString() };
  try {
    meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  } catch {
    /* 首次写入 */
  }
  meta.targets = meta.targets || {};
  meta.absent = meta.absent || [];
  for (const [rel, abs] of Object.entries(files)) {
    if (fs.existsSync(abs)) {
      const dest = path.join(backupRoot, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(abs, dest);
      meta.targets[rel] = abs;
      meta.absent = meta.absent.filter((p) => path.resolve(p) !== path.resolve(abs));
    } else if (!meta.absent.some((p) => path.resolve(p) === path.resolve(abs))) {
      meta.absent.push(abs);
    }
  }
  fs.writeFileSync(metaFile, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  return meta;
}

function snapshotBase(baseHome, backupRoot) {
  if (!fs.existsSync(baseHome)) return;
  const destRoot = path.join(backupRoot, 'base');
  for (const item of COPY_ITEMS) {
    const src = path.join(baseHome, item);
    if (!fs.existsSync(src)) continue;
    fs.cpSync(src, path.join(destRoot, item), { recursive: true, force: true });
  }
  for (const extra of ['AGENTS.md', 'AGENTS.incident.md', 'install.json']) {
    const src = path.join(baseHome, extra);
    if (fs.existsSync(src)) {
      fs.mkdirSync(destRoot, { recursive: true });
      fs.copyFileSync(src, path.join(destRoot, extra));
    }
  }
}

function installGlobal({ srcDir, prefix, withHooks, backupRoot }) {
  const baseHome = process.env.AGENT_BASE_HOME || path.join(prefix, '.agent-base');
  const settingsFile = path.join(prefix, '.claude', 'settings.json');
  const claudeFile = path.join(prefix, '.claude', 'CLAUDE.md');
  const previousMeta = readJson(path.join(baseHome, 'install.json')) || {};
  snapshot({ 'claude/settings.json': settingsFile, 'claude/CLAUDE.md': claudeFile }, backupRoot);
  snapshotBase(baseHome, backupRoot);
  copyBase(srcDir, baseHome);

  // 迁移：先摘掉上一版基座写入的权限，再合并新版；否则 allow 只会做并集，旧放行永远删不掉
  if (fs.existsSync(settingsFile)) {
    const existing = readJson(settingsFile) || {};
    const previous = previousMeta.permissions || { allow: LEGACY_ALLOW_0_2_0 };
    fs.writeFileSync(settingsFile, `${JSON.stringify(stripManaged(existing, { permissions: previous }), null, 2)}\n`, 'utf8');
  }

  const result = generate({ scope: 'global', srcDir: baseHome, prefix, withHooks, baseHome });
  for (const row of result.global.results) log(`  ${row.action.padEnd(10)} ${row.file}`);
  const managed = buildManagedSettings(baseHome, baseHome);
  fs.writeFileSync(
    path.join(baseHome, 'install.json'),
    `${JSON.stringify(
      {
        version: readVersion(baseHome),
        installedAt: new Date().toISOString(),
        prefix,
        baseHome,
        scope: 'global',
        permissions: managed.permissions,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  return baseHome;
}

function installProject({ srcDir, projectDir, prefix, withHooks, backupRoot, baseHome }) {
  if (!fs.existsSync(projectDir)) throw new Error(`项目目录不存在：${projectDir}`);
  const settingsFile = path.join(projectDir, '.claude', 'settings.json');
  const claudeFile = path.join(projectDir, 'CLAUDE.md');
  const cursorRules = path.join(projectDir, '.cursor', 'rules');
  snapshot(
    {
      'project/settings.json': settingsFile,
      'project/CLAUDE.md': claudeFile,
      'project/agent-base-dev.mdc': path.join(cursorRules, 'agent-base-dev.mdc'),
      'project/agent-base-incident.mdc': path.join(cursorRules, 'agent-base-incident.mdc'),
      'project/agent-base.mdc': path.join(cursorRules, 'agent-base.mdc'),
    },
    backupRoot,
  );
  const result = generate({ scope: 'project', srcDir, prefix: prefix || os.homedir(), projectDir, withHooks, baseHome });
  for (const row of result.project.results) log(`  ${row.action.padEnd(10)} ${row.file}`);
}

function latestBackup(baseHome) {
  const root = path.join(baseHome, 'backups');
  if (!fs.existsSync(root)) return null;
  const dirs = fs.readdirSync(root).filter((d) => fs.statSync(path.join(root, d)).isDirectory()).sort();
  return dirs.length ? path.join(root, dirs[dirs.length - 1]) : null;
}

function rollback({ prefix }) {
  const baseHome = process.env.AGENT_BASE_HOME || path.join(prefix, '.agent-base');
  const dir = latestBackup(baseHome);
  if (!dir) {
    log(`没有可用备份：${path.join(baseHome, 'backups')}`);
    return 1;
  }
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'targets.json'), 'utf8'));
  for (const [rel, abs] of Object.entries(meta.targets || {})) {
    const src = path.join(dir, rel);
    if (!fs.existsSync(src)) continue;
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.copyFileSync(src, abs);
    log(`  已还原 ${abs}  ←  ${rel}`);
  }
  const baseDir = path.join(dir, 'base');
  if (fs.existsSync(baseDir)) {
    for (const item of COPY_ITEMS) {
      const src = path.join(baseDir, item);
      if (!fs.existsSync(src)) continue;
      fs.cpSync(src, path.join(baseHome, item), { recursive: true, force: true });
    }
    for (const extra of ['AGENTS.md', 'AGENTS.incident.md', 'install.json']) {
      const src = path.join(baseDir, extra);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(baseHome, extra));
    }
    log(`  已还原基座文件  ←  ${baseDir}`);
  }
  for (const abs of meta.absent || []) {
    if (fs.existsSync(abs)) {
      fs.rmSync(abs);
      log(`  已删除本次新增 ${abs}`);
    }
  }
  log(`回滚完成：${dir}`);
  return 0;
}

function uninstall({ prefix, projectDir, keep, purge }) {
  const baseHome = process.env.AGENT_BASE_HOME || path.join(prefix, '.agent-base');
  const home = prefix || os.homedir();
  let managed = {};
  try {
    managed = buildManagedSettings(baseHome, baseHome);
  } catch {
    /* 基座目录已不存在：只清 hooks，权限条目需手工清 */
  }

  const settingsFile = path.join(home, '.claude', 'settings.json');
  if (fs.existsSync(settingsFile)) {
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    const next = stripManaged(settings, managed);
    fs.writeFileSync(settingsFile, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    log(`  已移除 settings.json 中的基座 hooks / 权限条目：${settingsFile}`);
  }
  if (removeManagedBlock(path.join(home, '.claude', 'CLAUDE.md'))) log(`  已移除全局 CLAUDE.md 托管块`);

  if (projectDir) {
    if (removeManagedBlock(path.join(projectDir, 'CLAUDE.md'))) log(`  已移除项目 CLAUDE.md 托管块`);
    const projectSettings = path.join(projectDir, '.claude', 'settings.json');
    if (fs.existsSync(projectSettings)) {
      const settings = JSON.parse(fs.readFileSync(projectSettings, 'utf8'));
      fs.writeFileSync(projectSettings, `${JSON.stringify(stripManaged(settings, managed), null, 2)}\n`, 'utf8');
      log(`  已移除项目 settings.json 中的基座 hooks`);
    }
    const cursorRules = path.join(projectDir, '.cursor', 'rules');
    for (const name of ['agent-base-dev.mdc', 'agent-base-incident.mdc', 'agent-base.mdc']) {
      const cursorFile = path.join(cursorRules, name);
      if (fs.existsSync(cursorFile)) {
        fs.rmSync(cursorFile);
        log(`  已删除 ${cursorFile}`);
      }
    }
    log(`  保留项目账本（用户数据）：${path.join(projectDir, 'tasks')}`);
  }

  if (keep) {
    log(`保留基座目录：${baseHome}`);
  } else if (fs.existsSync(baseHome)) {
    if (purge) {
      fs.rmSync(baseHome, { recursive: true, force: true });
      log(`  已删除基座目录（含备份）：${baseHome}`);
    } else {
      for (const item of COPY_ITEMS) {
        fs.rmSync(path.join(baseHome, item), { recursive: true, force: true });
      }
      for (const extra of ['AGENTS.md', 'AGENTS.incident.md', 'install.json']) {
        fs.rmSync(path.join(baseHome, extra), { force: true });
      }
      log(`  已删除基座受管文件，保留 backups（--purge 可全删）：${baseHome}`);
    }
  }
  return 0;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const action = args._[0] || 'install';
  const prefix = args.prefix ? path.resolve(args.prefix) : os.homedir();
  const srcDir = args.src ? path.resolve(args.src) : REPO_ROOT;
  const projectDir = args.project ? path.resolve(args.project) : null;
  // --no-global 时 hooks 只能放项目级，否则没有任何 agent 会记账
  const withHooks = Boolean(args['with-hooks']) || Boolean(args['no-global']);
  const baseHome = process.env.AGENT_BASE_HOME || path.join(prefix, '.agent-base');
  const backupRoot = path.join(baseHome, 'backups', stamp());

  if (action === 'rollback') {
    process.exit(rollback({ prefix }));
  }
  if (action === 'uninstall') {
    process.exit(uninstall({ prefix, projectDir, keep: Boolean(args.keep), purge: Boolean(args.purge) }));
  }
  if (action !== 'install') {
    log(`未知动作：${action}（可选 install / uninstall / rollback）`);
    process.exit(1);
  }

  log(`agent-base ${readVersion(srcDir)} · 安装`);
  log(`  源目录：${srcDir}`);
  log(`  基座目录：${baseHome}`);
  checkDeps();

  // --project 默认同时装全局（L0 只装一份）；--no-global 可只装项目
  const doGlobal = !args['no-global'] && (Boolean(args.global) || Boolean(projectDir) || !projectDir);
  const doProject = Boolean(projectDir);

  log('');
  log('开始安装：');
  if (doGlobal) installGlobal({ srcDir, prefix, withHooks, backupRoot });
  if (doProject) {
    const ruleSrc = fs.existsSync(path.join(baseHome, '.rulesync')) ? baseHome : srcDir;
    installProject({ srcDir: ruleSrc, projectDir, prefix, withHooks, backupRoot, baseHome: doGlobal ? baseHome : srcDir });
  }

  log('');
  log(`备份：${backupRoot}`);
  log('下一步：');
  log(`  1) 自检：node ${path.join(baseHome === srcDir ? srcDir : baseHome, 'scripts', 'health.mjs')} --project <项目目录>`);
  log(`  2) 开任务：node scripts/task.mjs open <短名> --dir <项目目录>`);
  log(`  3) 回滚：node scripts/install.mjs rollback   卸载：node scripts/install.mjs uninstall`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exit(main());
  } catch (err) {
    process.stderr.write(`安装失败：${err?.message || err}\n`);
    process.exit(1);
  }
}
