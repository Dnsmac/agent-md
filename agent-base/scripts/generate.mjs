#!/usr/bin/env node
// scripts/generate.mjs — 单一源 → 各 agent 运行时文件（离线可用，不依赖 npx）
// 源：.rulesync/rules/*.md、.rulesync/permissions.jsonc、.rulesync/hooks.jsonc
// 生成：AGENTS.md（L0）、<prefix>/.claude/{settings.json,CLAUDE.md}、项目 .claude/、.cursor/rules/
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..');

const MANAGED_HOOK_FILES = ['append-evidence.mjs', 'precompact-snapshot.mjs', 'guard-write.mjs'];
const BEGIN_PREFIX = '<!-- BEGIN agent-base';
const END_MARKER = '<!-- END agent-base -->';

export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      out._.push(arg);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

export function readJsonc(text) {
  let out = '';
  let inString = false;
  let inLine = false;
  let inBlock = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (inLine) {
      if (ch === '\n') {
        inLine = false;
        out += ch;
      }
      continue;
    }
    if (inBlock) {
      if (ch === '*' && next === '/') {
        inBlock = false;
        i += 1;
      }
      continue;
    }
    if (inString) {
      out += ch;
      if (ch === '\\') {
        out += next ?? '';
        i += 1;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLine = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlock = true;
      i += 1;
      continue;
    }
    out += ch;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

export function readVersion(dir) {
  try {
    return fs.readFileSync(path.join(dir, 'VERSION'), 'utf8').trim();
  } catch {
    return '0.0.0';
  }
}

function stripFrontmatter(text) {
  if (!text.startsWith('---')) return text;
  const end = text.indexOf('\n---', 3);
  if (end === -1) return text;
  return text.slice(text.indexOf('\n', end + 4) + 1);
}

function parseFrontmatter(text) {
  if (!text.startsWith('---')) return { meta: {}, body: text.trim() };
  const end = text.indexOf('\n---', 3);
  if (end === -1) return { meta: {}, body: text.trim() };
  const yaml = text.slice(3, end).trim();
  const body = text.slice(text.indexOf('\n', end + 4) + 1).trim();
  const meta = {};
  for (const line of yaml.split(/\r?\n/)) {
    const m = line.match(/^([\w-]+):\s*(.+)$/);
    if (!m) continue;
    let val = m[2].trim();
    if (val === 'true') val = true;
    else if (val === 'false') val = false;
    meta[m[1]] = val;
  }
  return { meta, body };
}

/** @returns {{ file: string, meta: Record<string, unknown>, body: string }[]} */
export function loadRules(srcDir) {
  const rulesDir = path.join(srcDir, '.rulesync', 'rules');
  if (!fs.existsSync(rulesDir)) return [];
  return fs
    .readdirSync(rulesDir)
    .filter((f) => f.endsWith('.md'))
    .map((file) => {
      const raw = fs.readFileSync(path.join(rulesDir, file), 'utf8');
      const { meta, body } = parseFrontmatter(raw);
      const layer = meta.layer === 'incident' ? 'incident' : 'dev';
      const alwaysApply = meta.alwaysApply !== false && layer === 'dev';
      return { file, meta: { ...meta, layer, alwaysApply }, body };
    })
    .sort((a, b) => {
      const ao = Number(a.meta.order);
      const bo = Number(b.meta.order);
      return (Number.isFinite(ao) ? ao : 999) - (Number.isFinite(bo) ? bo : 999) || a.file.localeCompare(b.file);
    });
}

function isTemplateOnly(rule) {
  return rule.meta.templateOnly === true || rule.meta.templateOnly === 'true';
}

function rulesByLayer(srcDir) {
  const rules = loadRules(srcDir);
  const dev = rules.filter((r) => r.meta.layer !== 'incident');
  return {
    dev,
    incident: rules.filter((r) => r.meta.layer === 'incident'),
    l1Core: dev.filter(isTemplateOnly),
  };
}

function joinBodies(rules) {
  return rules
    .map((r) => r.body)
    .filter(Boolean)
    .join('\n\n');
}

/** 全量拼接（兼容测试/旧引用） */
export function renderRules(srcDir) {
  const { dev, incident } = rulesByLayer(srcDir);
  return [joinBodies(dev), joinBodies(incident)].filter(Boolean).join('\n\n');
}

export function renderL0(srcDir) {
  const version = readVersion(srcDir);
  const { dev } = rulesByLayer(srcDir);
  const parts = [
    `# Agent 轻量底座 · 通用层（v${version}）`,
    '',
    '> 生成物，请勿手改。源：`.rulesync/rules/`。改完执行 `node scripts/generate.mjs`。',
    '',
    '> **定位：开发人员优先。** 日常会话默认只执行「开发」段。',
    '',
    joinBodies(dev),
    '',
  ];
  return `${parts.join('\n')}\n`;
}

/** 项目 AGENTS.md 用的 L1 契约（与 L0 同源，取 templateOnly 的规则） */
export function renderL1(srcDir) {
  const { l1Core } = rulesByLayer(srcDir);
  return joinBodies(l1Core);
}

/** 排障层单独生成，默认不进入 Claude Code 上下文（P1-2） */
export function renderIncident(srcDir) {
  const version = readVersion(srcDir);
  const { incident } = rulesByLayer(srcDir);
  const parts = [
    `# Agent 轻量底座 · 事件与排障（v${version}）`,
    '',
    '> 生成物，请勿手改。源：`.rulesync/rules/` 中 `layer: incident` 的文件。',
    '> 仅在 `/debug`、`/bsp`、活跃 `tasks/.active`、现网/压测时 Read 本文件。',
    '',
    joinBodies(incident),
    '',
  ];
  return `${parts.join('\n')}\n`;
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

/** 把 {{BASE}} 换成安装目录，保证 hook 与账本/脚本同版本 */
export function buildManagedSettings(srcDir, baseHome) {
  const permsRaw = fs.readFileSync(path.join(srcDir, '.rulesync', 'permissions.jsonc'), 'utf8');
  const hooksRaw = fs.readFileSync(path.join(srcDir, '.rulesync', 'hooks.jsonc'), 'utf8');
  const managed = readJsonc(hooksRaw.replaceAll('{{BASE}}', toPosix(baseHome)));
  return { permissions: readJsonc(permsRaw).permissions, hooks: managed };
}

function isManagedHookEntry(entry) {
  const text = JSON.stringify(entry);
  return MANAGED_HOOK_FILES.some((name) => text.includes(name));
}

export function mergePermissions(existing = {}, managed = {}) {
  const out = { ...existing };
  if (managed.defaultMode && !out.defaultMode) out.defaultMode = managed.defaultMode;
  for (const key of ['allow', 'ask', 'deny', 'additionalDirectories']) {
    const a = Array.isArray(existing[key]) ? existing[key] : [];
    const b = Array.isArray(managed[key]) ? managed[key] : [];
    const merged = [...new Set([...a, ...b])];
    if (merged.length) out[key] = merged;
    else if (key in out) delete out[key];
  }
  return out;
}

export function mergeHooks(existing = {}, managed = {}) {
  const out = {};
  for (const event of new Set([...Object.keys(existing), ...Object.keys(managed)])) {
    const keep = (Array.isArray(existing[event]) ? existing[event] : []).filter((e) => !isManagedHookEntry(e));
    const merged = [...keep, ...(Array.isArray(managed[event]) ? managed[event] : [])];
    if (merged.length) out[event] = merged;
  }
  return out;
}

/** 卸载用：只摘掉本基座写入的条目，保留用户自己的规则 */
export function stripManaged(settings = {}, managed = {}) {
  const out = { ...settings };
  if (out.hooks) {
    out.hooks = mergeHooks(out.hooks, {});
    if (!Object.keys(out.hooks).length) delete out.hooks;
  }
  if (out.permissions && managed.permissions) {
    const perms = { ...out.permissions };
    for (const key of ['allow', 'ask', 'deny']) {
      if (!Array.isArray(perms[key])) continue;
      const own = new Set(managed.permissions[key] || []);
      const kept = perms[key].filter((rule) => !own.has(rule));
      if (kept.length) perms[key] = kept;
      else delete perms[key];
    }
    if (managed.permissions.defaultMode && perms.defaultMode === managed.permissions.defaultMode) delete perms.defaultMode;
    if (Object.keys(perms).length) out.permissions = perms;
    else delete out.permissions;
  }
  return out;
}

export function applySettings(existing = {}, { permissions, hooks }) {
  const next = { ...existing };
  if (permissions) next.permissions = mergePermissions(existing.permissions, permissions);
  if (hooks) {
    const merged = mergeHooks(existing.hooks, hooks);
    if (Object.keys(merged).length) next.hooks = merged;
  }
  return next;
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeFile(file, text, { dryRun = false } = {}) {
  const prev = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  if (prev === text) return { file, action: 'unchanged' };
  if (dryRun) return { file, action: prev === null ? 'would-create' : 'would-update' };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
  return { file, action: prev === null ? 'created' : 'updated' };
}

export function upsertManagedBlock(file, bodyLines, version) {
  const block = `${BEGIN_PREFIX} v${version} (managed, do not edit) -->\n${bodyLines.join('\n')}\n${END_MARKER}\n`;
  const prev = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (!prev.trim()) return block;
  const start = prev.indexOf(BEGIN_PREFIX);
  if (start === -1) return `${prev.trimEnd()}\n\n${block}`;
  const end = prev.indexOf(END_MARKER, start);
  if (end === -1) return `${prev.trimEnd()}\n\n${block}`;
  const after = prev.slice(end + END_MARKER.length).replace(/^\n+/, '\n');
  const rest = after.trim() ? after : '';
  return `${prev.slice(0, start)}${block}${rest}`;
}

export function removeManagedBlock(file) {
  if (!fs.existsSync(file)) return false;
  const prev = fs.readFileSync(file, 'utf8');
  const start = prev.indexOf(BEGIN_PREFIX);
  if (start === -1) return false;
  const end = prev.indexOf(END_MARKER, start);
  if (end === -1) return false;
  const next = `${prev.slice(0, start)}${prev.slice(end + END_MARKER.length).replace(/^\n+/, '')}`.trim();
  if (!next) fs.rmSync(file);
  else fs.writeFileSync(file, `${next}\n`, 'utf8');
  return true;
}

function importPath(target) {
  const home = os.homedir();
  const rel = path.relative(home, target);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return `~/${toPosix(rel)}`;
  return toPosix(target);
}

function hasGlobalL0(prefix) {
  const file = path.join(prefix, '.claude', 'CLAUDE.md');
  try {
    return fs.readFileSync(file, 'utf8').includes(BEGIN_PREFIX);
  } catch {
    return false;
  }
}

function copyTreeIfMissing(src, dest, results, dryRun, overwrite = false) {
  if (path.resolve(src) === path.resolve(dest)) {
    results.push({ file: dest, action: 'same-as-source' });
    return;
  }
  if (fs.existsSync(dest) && !overwrite) {
    results.push({ file: dest, action: 'exists' });
    return;
  }
  if (dryRun) {
    results.push({ file: dest, action: 'would-create' });
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true, force: true });
  results.push({ file: dest, action: 'created' });
}

function assertBaseComplete(baseHome) {
  const required = [
    'VERSION',
    '.rulesync/permissions.jsonc',
    '.rulesync/hooks.jsonc',
    'hooks/append-evidence.mjs',
    'hooks/precompact-snapshot.mjs',
    'hooks/guard-write.mjs',
  ];
  const missing = required.filter((f) => !fs.existsSync(path.join(baseHome, f)));
  if (missing.length) {
    throw new Error(
      `基座目录不完整：${baseHome} 缺少 ${missing.join(', ')}；请先运行 node scripts/install.mjs install`,
    );
  }
}

function generateGlobal({ srcDir, prefix, dryRun, baseHome: baseHomeOption }) {
  const version = readVersion(srcDir);
  const baseHome = baseHomeOption || process.env.AGENT_BASE_HOME || path.join(prefix, '.agent-base');
  const results = [];

  assertBaseComplete(baseHome);

  results.push(writeFile(path.join(baseHome, 'AGENTS.md'), renderL0(srcDir), { dryRun }));
  results.push(writeFile(path.join(baseHome, 'AGENTS.incident.md'), renderIncident(srcDir), { dryRun }));

  const settingsFile = path.join(prefix, '.claude', 'settings.json');
  const existing = readJsonFile(settingsFile) || {};
  const managed = buildManagedSettings(srcDir, baseHome);
  const next = applySettings(existing, managed);
  results.push(writeFile(settingsFile, `${JSON.stringify(next, null, 2)}\n`, { dryRun }));

  const claudeFile = path.join(prefix, '.claude', 'CLAUDE.md');
  const l0 = path.join(baseHome, 'AGENTS.md');
  results.push(writeFile(claudeFile, upsertManagedBlock(claudeFile, [`@${importPath(l0)}`], version), { dryRun }));

  return { results, baseHome, version };
}

function generateProject({ srcDir, projectDir, prefix, dryRun, withHooks, baseHome: baseHomeOption }) {
  const version = readVersion(srcDir);
  const baseHome = baseHomeOption || process.env.AGENT_BASE_HOME || path.join(prefix, '.agent-base');
  const results = [];

  // 从基座仓根目录直接运行 generate 时，不把项目脚手架写回基座自身
  if (path.resolve(projectDir) === path.resolve(srcDir)) {
    results.push({ file: projectDir, action: 'skipped (project == source)' });
    return { results, baseHome, version };
  }

  // 模板属于生成物，允许覆盖；AGENTS.md / INDEX.md 可能已被用户改写，只在缺失时创建
  copyTreeIfMissing(path.join(srcDir, 'tasks', '_template'), path.join(projectDir, 'tasks', '_template'), results, dryRun, true);
  copyTreeIfMissing(path.join(srcDir, 'tasks', 'INDEX.md'), path.join(projectDir, 'tasks', 'INDEX.md'), results, dryRun);

  const projectAgents = path.join(projectDir, 'AGENTS.md');
  if (fs.existsSync(projectAgents)) {
    results.push({ file: projectAgents, action: 'exists' });
  } else {
    const templateFile = path.join(srcDir, 'templates', 'PROJECT-AGENTS.md');
    const template = fs.readFileSync(templateFile, 'utf8');
    const body = template.includes('{{L1_CORE}}')
      ? template.replace('{{L1_CORE}}', renderL1(srcDir).trim())
      : template;
    results.push(writeFile(projectAgents, body, { dryRun }));
  }

  const imports = [];
  if (!hasGlobalL0(prefix) && fs.existsSync(path.join(baseHome, 'AGENTS.md'))) imports.push(`@${importPath(path.join(baseHome, 'AGENTS.md'))}`);
  imports.push('@AGENTS.md');
  const claudeFile = path.join(projectDir, 'CLAUDE.md');
  results.push(writeFile(claudeFile, upsertManagedBlock(claudeFile, imports, version), { dryRun }));

  const settingsFile = path.join(projectDir, '.claude', 'settings.json');
  const existing = readJsonFile(settingsFile) || {};
  const managed = buildManagedSettings(srcDir, baseHome);
  const next = applySettings(existing, { permissions: managed.permissions, hooks: withHooks ? managed.hooks : {} });
  results.push(writeFile(settingsFile, `${JSON.stringify(next, null, 2)}\n`, { dryRun }));

  const cursorDir = path.join(projectDir, '.cursor', 'rules');
  const { dev, incident } = rulesByLayer(srcDir);
  const devBody = joinBodies(dev);
  const incidentBody = joinBodies(incident);
  const devMdc = `---\ndescription: Agent 底座 · 开发默认（生成物勿手改）\nglobs:\nalwaysApply: true\n---\n\n${devBody}\n`;
  const incidentMdc = `---\ndescription: Agent 底座 · 事件与排障（@ 引用；/debug、/bsp、task 时）\nglobs:\nalwaysApply: false\n---\n\n${incidentBody}\n`;
  results.push(writeFile(path.join(cursorDir, 'agent-base-dev.mdc'), devMdc, { dryRun }));
  results.push(writeFile(path.join(cursorDir, 'agent-base-incident.mdc'), incidentMdc, { dryRun }));
  const legacyMdc = path.join(cursorDir, 'agent-base.mdc');
  if (!dryRun && fs.existsSync(legacyMdc)) {
    fs.rmSync(legacyMdc);
    results.push({ file: legacyMdc, action: 'removed' });
  }

  return { results, baseHome, version };
}

export function generate(options) {
  const {
    scope = 'l0',
    srcDir = REPO_ROOT,
    prefix = os.homedir(),
    projectDir = process.cwd(),
    dryRun = false,
    withHooks = false,
    baseHome = undefined,
  } = options;
  const out = { global: null, project: null, l0: null };
  if (scope === 'l0' || scope === 'all') {
    out.l0 = [
      writeFile(path.join(srcDir, 'AGENTS.md'), renderL0(srcDir), { dryRun }),
      writeFile(path.join(srcDir, 'AGENTS.incident.md'), renderIncident(srcDir), { dryRun }),
    ];
  }
  if (scope === 'global' || scope === 'all') out.global = generateGlobal({ srcDir, prefix, dryRun, baseHome });
  if (scope === 'project' || scope === 'all') out.project = generateProject({ srcDir, projectDir, prefix, dryRun, withHooks, baseHome });
  return out;
}

function printResult(result) {
  const rows = [];
  if (Array.isArray(result.l0)) rows.push(...result.l0);
  else if (result.l0) rows.push(result.l0);
  for (const group of [result.global, result.project]) {
    if (group) rows.push(...group.results);
  }
  for (const row of rows) process.stdout.write(`  ${row.action.padEnd(14)} ${row.file}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const scope = args.scope || 'l0';
  const result = generate({
    scope,
    srcDir: args.src ? path.resolve(args.src) : REPO_ROOT,
    prefix: args.prefix ? path.resolve(args.prefix) : os.homedir(),
    projectDir: args.project ? path.resolve(args.project) : process.cwd(),
    dryRun: Boolean(args['dry-run']),
    withHooks: Boolean(args['with-hooks']),
  });
  process.stdout.write(`agent-base generate (scope=${scope})\n`);
  printResult(result);
  if (result.global) process.stdout.write(`  基座目录：${result.global.baseHome}\n`);
}
