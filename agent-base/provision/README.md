# 只读身份开户模板

> 一次性手工执行；把 `<...>` 换成环境值，凭证不要写进仓库。
> 验收统一用 `node scripts/verify-readonly.mjs`（写探针必须被拒）。

| 目标 | 模板 | 关键限制 | 验收 |
|---|---|---|---|
| MySQL | `mysql-diag.sql` | 指定 schema SELECT；`PROCESS`/`REPLICATION CLIENT`；连接数 5；30s 超时 | `verify-readonly --mysql` |
| 达梦 | `dm-diag.sql` | 指定 schema SELECT；会话数/语句超时（按版本核对 `[假设]`） | `verify-readonly --dm`（当前仅提示手工验收） |
| Redis | `redis-diag.acl` | `+@read`，禁 `KEYS/FLUSH/CONFIG/SHUTDOWN/MONITOR`，补 `INFO/SLOWLOG` | `verify-readonly --redis` |
| Elasticsearch | `es-diag-role.json` | `cluster:monitor` + `indices:read`，无写/manage | `verify-readonly --es` |
| K8s | `k8s-diag-role.yaml` | get/list/watch；**排除 secrets/exec/portforward** | `verify-readonly --k8s` |

## 执行顺序

1. 先用模板建账号/角色（只读）。
2. 导出凭证为环境变量：`DIAG_MYSQL_*`、`DIAG_REDIS_*`、`DIAG_ES_*`、`KUBECONFIG`。
3. 跑写探针；任何一项“写入成功”都视为失败，禁止开工。
4. 把账号创建时间、轮转日期记到项目 `decisions.md` 或环境清单；90 天轮转。

## 注意

- `PROCESS`、`REPLICATION CLIENT`、`cluster:monitor` 是只读运维权限，但要单独说明用途，不要顺手给 `ALL`。
- K8s 的 `get secrets` 等于拿到 Secret 明文；只读身份也不能给。
- 模板里的密码占位符不要替换后提交；凭证只存系统凭据/600 权限文件。
