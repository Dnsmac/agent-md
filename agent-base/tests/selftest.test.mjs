import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkBash } from '../hooks/guard-write.mjs';
import { appendEvidence, clipText, redact } from '../hooks/_lib.mjs';
import { generate, renderIncident, renderL0, renderL1 } from '../scripts/generate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.execPath;

function tmp(prefix = 'agent-base-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function run(script, args = [], input = '', extraEnv = {}) {
  return spawnSync(NODE, [path.join(ROOT, script), ...args], {
    input,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, ...extraEnv },
  });
}

function rm(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

test('guard: git commit 信息里出现 curl 不误杀', () => {
  assert.equal(checkBash('git commit -m "fix curl timeout"'), null);
  assert.equal(checkBash('git log --grep "drop table"'), null);
});

test('guard: 高危命令按首程序判定', () => {
  assert.equal(checkBash('node -e "1+1"')?.kind, 'ask');
  assert.equal(checkBash('cat > .env <<EOF\nX=1\nEOF')?.kind, 'ask');
  assert.equal(checkBash('find . -exec rm -rf {} \\;')?.kind, 'ask');
  assert.equal(checkBash('mysql -e "drop table users"')?.kind, 'deny');
  assert.equal(checkBash('mysql diag < dump.sql')?.kind, 'ask');
  assert.equal(checkBash('kubectl get secrets -n iot')?.kind, 'deny');
  assert.equal(checkBash('kubectl config view --raw')?.kind, 'ask');
  assert.equal(checkBash('redis-cli SET k v')?.kind, 'ask');
  assert.equal(checkBash('redis-cli FLUSHALL')?.kind, 'deny');
  assert.equal(checkBash('curl -s http://x')?.kind, 'deny');
});

test('guard: /dev/null 重定向不触发', () => {
  assert.equal(checkBash('echo hi > /dev/null'), null);
  assert.equal(checkBash('cmd 2>/dev/null'), null);
});

test('redact: Basic/私钥/连接串/普通密码', () => {
  assert.match(redact('Authorization: Basic dXNlcjpwYXNz'), /\*\*\*/);
  assert.doesNotMatch(redact('Authorization: Basic dXNlcjpwYXNz'), /dXNlcjpwYXNz/);
  assert.equal(
    redact('-----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY-----'),
    '[REDACTED PRIVATE KEY]',
  );
  assert.match(redact('mysql://user:pass@host/db'), /user:\*\*\*@host/);
  assert.match(redact('DB_PASSWORD: s3cr3t'), /DB_PASSWORD: \*\*\*/);
  assert.match(redact('Cookie: session=abcdef123456'), /Cookie: \*\*\*/);
});

test('clipText: 按字节截断，不报错', () => {
  const out = clipText('中'.repeat(5000));
  assert.equal(out.truncated, true);
  assert.ok(Buffer.byteLength(out.text, 'utf8') <= 8192);
});

test('evidence: 5MB 轮转后 E# 不回退', () => {
  const dir = tmp('agent-base-rotate-');
  try {
    fs.writeFileSync(path.join(dir, 'evidence.md'), `${'x'.repeat(5 * 1024 * 1024)}\n[E7] old\n`);
    fs.writeFileSync(path.join(dir, '.state.json'), JSON.stringify({ lastEvidenceId: 7 }));
    const id = appendEvidence(dir, (n) => `\n[E${n}] rotated test\n`);
    assert.equal(id, 8);
    assert.ok(fs.readdirSync(dir).some((f) => /^evidence-\d+\.md$/.test(f)));
    assert.match(fs.readFileSync(path.join(dir, 'evidence.md'), 'utf8'), /\[E8\]/);
  } finally {
    rm(dir);
  }
});

test('L0 与排障层分离', () => {
  const l0 = renderL0(ROOT);
  const incident = renderIncident(ROOT);
  const l1 = renderL1(ROOT);
  assert.match(l0, /L1 默认义务/);
  assert.match(l0, /AGENTS\.incident\.md/);
  assert.match(l1, /L1 默认义务/);
  assert.doesNotMatch(l1, /开发扩展/);
  assert.doesNotMatch(l0, /同一假设验证 3 次/);
  assert.match(incident, /同一假设验证 3 次/);
});

test('generate: project==source 时跳过，不自复制', () => {
  const parsed = generate({ scope: 'project', srcDir: ROOT, projectDir: ROOT, prefix: tmp() });
  assert.equal(parsed.project.results[0].action, 'skipped (project == source)');
});

test('generate: 项目脚手架生成', () => {
  const project = tmp('agent-base-proj-');
  const home = tmp('agent-base-home-');
  try {
    generate({ scope: 'project', srcDir: ROOT, projectDir: project, prefix: home });
    for (const rel of [
      'CLAUDE.md',
      'AGENTS.md',
      '.claude/settings.json',
      '.cursor/rules/agent-base-dev.mdc',
      '.cursor/rules/agent-base-incident.mdc',
      'tasks/_template/evidence.md',
    ]) {
      assert.ok(fs.existsSync(path.join(project, rel)), rel);
    }
    const claude = fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8');
    assert.match(claude, /@AGENTS\.md/);
    const projectAgents = fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8');
    assert.match(projectAgents, /L1 默认义务/);
    assert.ok(projectAgents.split(/\r?\n/).filter(Boolean).length <= 32, `项目 AGENTS.md 超长：${projectAgents.split(/\r?\n/).filter(Boolean).length} 行`);
  } finally {
    rm(project);
    rm(home);
  }
});

test('task: open/close 幂等更新 INDEX', () => {
  const project = tmp('agent-base-task-');
  try {
    const open = run('scripts/task.mjs', ['open', 'selftest', '--dir', project], '', { AGENT_BASE_HOME: ROOT });
    assert.equal(open.status, 0, open.stderr);
    const id = fs.readFileSync(path.join(project, 'tasks', '.active'), 'utf8').trim();

    const close1 = run('scripts/task.mjs', ['close', '--dir', project], '', { AGENT_BASE_HOME: ROOT });
    assert.equal(close1.status, 0, close1.stderr);
    run('scripts/task.mjs', ['use', id, '--dir', project], '', { AGENT_BASE_HOME: ROOT });
    const close2 = run('scripts/task.mjs', ['close', '--dir', project], '', { AGENT_BASE_HOME: ROOT });
    assert.equal(close2.status, 0, close2.stderr);

    const index = fs.readFileSync(path.join(project, 'tasks', 'INDEX.md'), 'utf8');
    assert.equal(index.split(`| ${id} |`).length - 1, 1, 'INDEX 中同一任务只应有一行');

    fs.writeFileSync(path.join(project, 'tasks', id, 'conclusion.md'), '# 结项结论\n- 根因：连接池耗尽\n- 证据：E1\n');
    const promote = run('scripts/task.mjs', ['promote', id, '--dir', project], '', { AGENT_BASE_HOME: ROOT });
    assert.equal(promote.status, 0, promote.stderr);
    assert.match(fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8'), /连接池耗尽/);
  } finally {
    rm(project);
  }
});

test('task: 模板缺失时明确失败，不写空占位', () => {
  const project = tmp('agent-base-notpl-');
  try {
    const res = run('scripts/task.mjs', ['open', 'notpl', '--dir', project], '', { AGENT_BASE_HOME: ROOT });
    // AGENT_BASE_HOME 指向 ROOT，模板存在；这里改用临时空基座验证
    const emptyBase = tmp('agent-base-empty-');
    const res2 = spawnSync(NODE, [path.join(ROOT, 'scripts/task.mjs'), 'open', 'notpl', '--dir', project], {
      encoding: 'utf8',
      env: { ...process.env, AGENT_BASE_HOME: emptyBase },
    });
    assert.notEqual(res2.status, 0);
    assert.match(`${res2.stderr}${res2.stdout}`, /任务模板缺失/);
    rm(emptyBase);
    // 正常基座下应成功
    assert.equal(res.status, 0, res.stderr);
  } finally {
    rm(project);
  }
});

test('hooks: evidence 落盘 + 脱敏 + PreCompact 快照', () => {
  const project = tmp('agent-base-hook-');
  try {
    assert.equal(run('scripts/task.mjs', ['open', 'hook', '--dir', project], '', { AGENT_BASE_HOME: ROOT }).status, 0);
    const task = fs.readFileSync(path.join(project, 'tasks', '.active'), 'utf8').trim();
    const payload = JSON.stringify({
      tool_name: 'Bash',
      tool_input: { command: 'echo hi' },
      tool_response: { stdout: 'hi\npassword=abc123' },
      cwd: project,
    });
    const ev = run('hooks/append-evidence.mjs', [], payload);
    assert.equal(ev.status, 0, ev.stderr);
    const evidence = fs.readFileSync(path.join(project, 'tasks', task, 'evidence.md'), 'utf8');
    assert.match(evidence, /\[E1\]/);
    assert.match(evidence, /password=\*\*\*/);

    const transcript = path.join(project, 'transcript.jsonl');
    fs.writeFileSync(transcript, '{"role":"user"}\n');
    const pc = run(
      'hooks/precompact-snapshot.mjs',
      [],
      JSON.stringify({ transcript_path: transcript, trigger: 'auto', cwd: project }),
    );
    assert.equal(pc.status, 0, pc.stderr);
    const files = fs.readdirSync(path.join(project, 'tasks', task));
    assert.ok(files.some((f) => f.startsWith('compact-')), files.join(','));
  } finally {
    rm(project);
  }
});

test('install: 旧版放行条目会被迁移移除，用户自定义保留', () => {
  const home = tmp('agent-base-migrate-');
  try {
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.claude', 'settings.json'),
      JSON.stringify({ permissions: { allow: ['Bash(node:*)', 'Bash(cat:*)', 'Bash(lsof:*)'] } }, null, 2),
    );
    const ins = run('scripts/install.mjs', ['install', '--prefix', home], '', { AGENT_BASE_HOME: '' });
    assert.equal(ins.status, 0, `${ins.stdout}\n${ins.stderr}`);
    const settings = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
    assert.ok(!settings.permissions.allow.includes('Bash(node:*)'));
    assert.ok(!settings.permissions.allow.includes('Bash(cat:*)'));
    assert.ok(settings.permissions.allow.includes('Bash(lsof:*)'));
    assert.ok(fs.existsSync(path.join(home, '.agent-base', 'AGENTS.incident.md')));
  } finally {
    rm(home);
  }
});

test('install: 临时前缀安装完整，health 可开工', () => {
  const home = tmp('agent-base-install-');
  const project = tmp('agent-base-install-proj-');
  try {
    const ins = run('scripts/install.mjs', ['install', '--prefix', home], '', { AGENT_BASE_HOME: '' });
    assert.equal(ins.status, 0, `${ins.stdout}\n${ins.stderr}`);
    for (const rel of [
      '.agent-base/VERSION',
      '.agent-base/package.json',
      '.agent-base/tests/selftest.test.mjs',
      '.agent-base/hooks/guard-write.mjs',
      '.agent-base/hooks/append-evidence.mjs',
      '.agent-base/.rulesync/permissions.jsonc',
      '.claude/settings.json',
      '.claude/CLAUDE.md',
    ]) {
      assert.ok(fs.existsSync(path.join(home, rel)), rel);
    }
    const gen = spawnSync(
      NODE,
      [path.join(ROOT, 'scripts/generate.mjs'), '--scope', 'project', '--project', project, '--prefix', home],
      { encoding: 'utf8', env: { ...process.env, AGENT_BASE_HOME: path.join(home, '.agent-base') } },
    );
    assert.equal(gen.status, 0, gen.stderr);
    const health = spawnSync(
      NODE,
      [path.join(ROOT, 'scripts/health.mjs'), '--prefix', home, '--project', project],
      { encoding: 'utf8', env: { ...process.env, AGENT_BASE_HOME: path.join(home, '.agent-base') } },
    );
    assert.equal(health.status, 0, `${health.stdout}\n${health.stderr}`);
  } finally {
    rm(home);
    rm(project);
  }
});
