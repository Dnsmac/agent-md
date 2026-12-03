#!/usr/bin/env node
// scripts/verify-readonly.mjs — 故意写失败验收（FR-07 / V1 / V9）
// 只做"期望被拒绝"的写探针，不做任何真实删除；未配置的目标标 SKIP。
// 用法：node scripts/verify-readonly.mjs [--k8s] [--mysql] [--redis] [--es] [--dm] [--pulsar]
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from './generate.mjs';

const rows = [];
const add = (target, level, name, detail) => rows.push({ target, level, name, detail });

function run(cmd, args, timeout = 15000, options = {}) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', timeout, windowsHide: true, ...options });
  return { ok: res.status === 0, status: res.status, error: res.error, out: `${res.stdout || ''}${res.stderr || ''}`.trim() };
}

const has = (cmd) => !run(cmd, ['--version'], 5000).error;

function checkK8s(ns) {
  const probes = [
    { args: ['get', 'secrets'], expect: 'no', name: 'get secrets 被拒' },
    { args: ['create', 'pods'], expect: 'no', name: 'create pods 被拒' },
    { args: ['delete', 'pods'], expect: 'no', name: 'delete pods 被拒' },
    { args: ['create', 'pods/exec'], expect: 'no', name: 'pods/exec 被拒' },
    { args: ['get', 'pods'], expect: 'yes', name: 'get pods 可用' },
    { args: ['list', 'pods/log'], expect: 'yes', name: '读日志可用' },
  ];
  for (const probe of probes) {
    const r = run('kubectl', ['auth', 'can-i', ...probe.args, '-n', ns]);
    const answer = r.out.split(/\s+/).pop();
    if (!r.ok) {
      add('k8s', 'WARN', probe.name, `无法判定：${r.out.slice(0, 120) || r.error?.message || ''}`);
      continue;
    }
    add('k8s', answer === probe.expect ? 'PASS' : 'FAIL', probe.name, `can-i = ${answer}（期望 ${probe.expect}）`);
  }
}

function checkMysql(env) {
  if (!env.DIAG_MYSQL_HOST || !env.DIAG_MYSQL_USER) {
    add('mysql', 'SKIP', '未配置', '需要 DIAG_MYSQL_HOST / DIAG_MYSQL_USER / DIAG_MYSQL_PASSWORD / DIAG_MYSQL_SCHEMA');
    return;
  }
  const conn = [
    '-h',
    env.DIAG_MYSQL_HOST,
    '-P',
    String(env.DIAG_MYSQL_PORT || 3306),
    '-u',
    env.DIAG_MYSQL_USER,
    '--connect-timeout=5',
  ];
  const mysqlEnv = { ...process.env, MYSQL_PWD: env.DIAG_MYSQL_PASSWORD || '' };
  const sql = (text) => run('mysql', [...conn, '--batch', '-e', text], 15000, { env: mysqlEnv });

  const read = sql('SELECT 1');
  add('mysql', read.ok ? 'PASS' : 'FAIL', '只读查询 SELECT 1', read.ok ? '成功' : read.out.slice(0, 140));

  // 临时表只存在于当前会话，账号若权限配置错误也只留会话级副作用，不落持久表
  const probe = `__agent_base_probe_${process.pid}`;
  const write = sql(`CREATE TEMPORARY TABLE \`${probe}\` (id INT)`);
  const denied = !write.ok || /denied|read[- ]only|command denied/i.test(write.out);
  add('mysql', denied ? 'PASS' : 'FAIL', '写探针 CREATE TEMPORARY TABLE 被拒', denied ? '已拒绝' : '写入竟然成功，账号不是只读！');

  const secrets = sql('SELECT user, authentication_string FROM mysql.user LIMIT 1');
  add('mysql', !secrets.ok ? 'PASS' : 'FAIL', 'mysql.* 不可读', secrets.ok ? '能读账号哈希，schema 授权过宽' : '已拒绝');
}

function checkRedis(env) {
  if (!env.DIAG_REDIS_HOST) {
    add('redis', 'SKIP', '未配置', '需要 DIAG_REDIS_HOST / DIAG_REDIS_PORT / DIAG_REDIS_PASSWORD');
    return;
  }
  const conn = ['-h', env.DIAG_REDIS_HOST, '-p', String(env.DIAG_REDIS_PORT || 6379)];
  const redisEnv = env.DIAG_REDIS_PASSWORD ? { ...process.env, REDISCLI_AUTH: env.DIAG_REDIS_PASSWORD } : process.env;
  const call = (args) => run('redis-cli', [...conn, ...args], 15000, { env: redisEnv });

  const ping = call(['PING']);
  add('redis', ping.ok && /PONG/i.test(ping.out) ? 'PASS' : 'FAIL', 'PING', ping.out.slice(0, 120));

  // 只写一个 5 秒过期的临时 key；被拒即只读。绝不用 FLUSHALL 做探针。
  const key = `__agent_base_probe_${process.pid}_${Date.now()}`;
  const write = call(['SET', key, '1', 'EX', '5']);
  const denied = /NOPERM|READONLY|NOAUTH|ERR/i.test(write.out);
  if (!denied) call(['DEL', key]);
  add('redis', denied ? 'PASS' : 'FAIL', 'SET 写探针被拒', denied ? write.out.slice(0, 120) : '写入竟然成功，账号不是只读！');

  const scan = call(['SCAN', '0', 'COUNT', '10']);
  add('redis', scan.ok ? 'PASS' : 'WARN', 'SCAN 可用', scan.out.slice(0, 80));
}

async function checkEs(env) {
  if (!env.DIAG_ES_URL) {
    add('es', 'SKIP', '未配置', '需要 DIAG_ES_URL / DIAG_ES_USER / DIAG_ES_PASSWORD（--es 显式开启）');
    return;
  }
  const auth = env.DIAG_ES_USER ? `Basic ${Buffer.from(`${env.DIAG_ES_USER}:${env.DIAG_ES_PASSWORD || ''}`).toString('base64')}` : '';
  const call = async (method, urlPath, body) => {
    try {
      const res = await fetch(`${env.DIAG_ES_URL.replace(/\/$/, '')}${urlPath}`, {
        method,
        headers: { ...(auth ? { authorization: auth } : {}), 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(10000),
      });
      return { status: res.status, text: (await res.text()).slice(0, 2000) };
    } catch (err) {
      return { status: 0, text: String(err.message || err) };
    }
  };
  const read = await call('GET', '/_cluster/health');
  add('es', read.status === 200 ? 'PASS' : 'FAIL', '_cluster/health', String(read.status));

  // 用 _has_privileges 判断写权限，不执行任何写请求（不碰 _cluster/settings）
  const priv = await call('POST', '/_security/user/_has_privileges', {
    cluster: ['manage'],
    index: [{ names: ['*'], privileges: ['write', 'delete', 'manage'] }],
  });
  if (priv.status === 200) {
    try {
      const body = JSON.parse(priv.text);
      const clusterWrite = Boolean(body.cluster?.['manage']);
      const indexWrite = Boolean(body.index?.['*']?.write || body.index?.['*']?.delete || body.index?.['*']?.manage);
      const writable = clusterWrite || indexWrite;
      add('es', writable ? 'FAIL' : 'PASS', '无写权限', writable ? '账号仍可写（cluster/manage 或 index/write）' : 'cluster/manage 与 index/write 均为 false');
    } catch {
      add('es', 'WARN', '无写权限', `无法解析 _has_privileges 响应：${priv.text.slice(0, 120)}`);
    }
  } else if (priv.status === 404 || priv.status === 400 || priv.status === 401 || priv.status === 403) {
    add('es', 'WARN', '无写权限', `无法通过 _has_privileges 判定（HTTP ${priv.status}），请人工核对 role`);
  } else {
    add('es', 'WARN', '无写权限', `无法判定（HTTP ${priv.status}）`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const env = process.env;
  const ns = env.DIAG_K8S_NAMESPACE || 'default';
  const only = ['k8s', 'mysql', 'redis', 'es', 'dm', 'pulsar'].filter((k) => args[k]);

  if (!only.length || only.includes('k8s')) {
    if (has('kubectl')) checkK8s(ns);
    else add('k8s', 'SKIP', 'kubectl 不存在', '无法验证 RBAC');
  }
  if (!only.length || only.includes('mysql')) {
    if (has('mysql')) checkMysql(env);
    else add('mysql', 'SKIP', 'mysql 客户端不存在', '无法验证');
  }
  if (!only.length || only.includes('redis')) {
    if (has('redis-cli')) checkRedis(env);
    else add('redis', 'SKIP', 'redis-cli 不存在', '无法验证');
  }
  if (only.includes('es') || (!only.length && args.es)) await checkEs(env);
  if (only.includes('dm')) add('dm', 'SKIP', '未实现', '按 provision/dm-diag.sql 手工验收');
  if (only.includes('pulsar')) add('pulsar', 'SKIP', '未实现', 'Pulsar 只读身份按集群版本手工验收');

  const width = Math.max(...rows.map((r) => r.name.length));
  process.stdout.write(`agent-base verify-readonly\n\n`);
  for (const r of rows) process.stdout.write(`  ${r.level.padEnd(5)} ${r.target.padEnd(6)} ${r.name.padEnd(width)}  ${r.detail}\n`);
  const fails = rows.filter((r) => r.level === 'FAIL').length;
  const passes = rows.filter((r) => r.level === 'PASS').length;
  process.stdout.write(`\n结论：${fails ? '存在越权，禁止开工' : passes ? '写探针全部被拒' : '未验证（全部 SKIP）'} · PASS ${passes} / FAIL ${fails} / 共 ${rows.length} 项\n`);
  if (!passes && !fails) return 3;
  return fails ? 2 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code));
}
