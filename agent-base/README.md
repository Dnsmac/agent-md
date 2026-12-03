# Agent 轻量底座（agent-base）

**定位：开发人员优先。** 提示词默认是「资深后端同事」（读代码→最小 diff→可验证）；线上/压测排障（授权、账本、E#）在 `/debug`、`/bsp` 或活跃 `tasks/` 时再启用。

把**授权、记忆、配置**从模型身上挪到环境侧：只读身份兜底、磁盘账本兜底、单一源生成配置。
无服务端、无常驻进程，依赖仅 Node（git / rulesync 可选）。

对应需求：`../agent-轻量底座-需求文档.md`（v2）。

## 三件事与三个落点

| 不可靠的东西 | 底座的做法 | 落点 |
|---|---|---|
| 授权 | 只读身份是唯一边界；`deny`/`ask` 只当误操作护栏 | 账号/RBAC（L3）+ `settings.json` permissions |
| 记忆 | 每轮重读磁盘账本，上下文压缩不丢结论 | `tasks/<id>/*.md` + PreCompact 快照 |
| 配置 | 只改 `.rulesync/`，生成到各 agent | 内置生成器（离线），rulesync 可选 |

## 快速开始

```powershell
# Windows：全局安装（L0 协议 + hooks + 权限护栏 + Cursor 规则）
.\scripts\install.ps1

# 接入一个项目（生成 CLAUDE.md / .claude/settings.json / .cursor/rules / tasks 脚手架）
.\scripts\install.ps1 --project D:\demo\iot

# 自检：一条命令判断能不能开工
node scripts\health.mjs --project D:\demo\iot

# 开工：建任务账本（ID 带随机后缀，同日同名不冲突）
node scripts\task.mjs open 订单超时 --dir D:\demo\iot
```

```sh
# Linux / macOS 等价命令
sh scripts/install.sh
sh scripts/install.sh --project /opt/app
sh scripts/health.sh --project /opt/app
node scripts/task.mjs open leak --dir /opt/app
```

安装会先备份再写：`<基座>/backups/<时间戳>/`，`node scripts/install.mjs rollback` 一键回滚，
`node scripts/install.mjs uninstall [--project <dir>]` 只摘基座条目（保留用户配置与账本数据）。

> 项目内没有 `scripts/`：账本命令用 `node ~/.agent-base/scripts/task.mjs ...`，或在基座目录执行并加 `--dir <项目>`。
> 回归测试：`node --test tests/selftest.test.mjs`（13 项）。

## 日常流程

1. 用户填 `tasks/<id>/context.md`（只填一次，变更追加）。
2. Agent 读账本 → 维护 `hypotheses.md`（H#/状态/E#）。
3. 只读取证，PostToolUse hook 自动追加 `evidence.md`（E#，8KB 截断、脱敏、5MB 轮转）。
4. 输出三类之一：带 E# 的结论 / 写授权阻塞 / 信息缺口。
5. 结项 `node scripts/task.mjs close --dir <项目>`：写 `conclusion.md` + 指标行；确认结论稳定后 `node scripts/task.mjs promote --dir <项目>` 把根因/证据回流到项目 `AGENTS.md`。

## 目录

```
agent-base/
├── VERSION / CHANGELOG.md      # 版本与回滚依据
├── AGENTS.md                   # L0 开发默认协议（生成物，无环境信息）
├── AGENTS.incident.md          # 排障层（生成物，默认不加载，/debug 时 Read）
├── .rulesync/                  # 唯一源：改这里
│   ├── rules/*.md              #   00/15 开发默认；10/20/30 事件层 → AGENTS.md / .cursor/rules
│   ├── permissions.jsonc       #   → settings.json 的 permissions
│   └── hooks.jsonc             #   → settings.json 的 hooks（exec form，不依赖 shell）
├── hooks/
│   ├── append-evidence.mjs     # PostToolUse：stdin JSON → 截断/脱敏/加锁/轮转
│   ├── precompact-snapshot.mjs # PreCompact：读 transcript_path 落快照
│   └── guard-write.mjs         # PreToolUse：高危命令 deny/ask（纵深防御）
├── tasks/_template/            # 账本 5 文件
├── templates/PROJECT-AGENTS.md # L1 环境 + L2 项目差异（≤30 行）
├── scripts/                    # generate / install / task / health / verify-readonly
├── compat/                     # 多 agent 矩阵 + Codex 降级模板
├── provision/                  # MySQL/达梦/Redis/ES/K8s 只读开户模板
├── mcp/.mcp.json.template      # MCP 接入模板（${VAR} 展开，无明文）
└── tests/                      # node --test 回归
```

**L0 不含 IP / 库名 / 账号**；这些只出现在项目的 `AGENTS.md`（≤30 行）里，所以基座装到任意项目都不会串环境。

## 与需求文档 P0 修正的对应

| 编号 | 修正 | 本仓实现 |
|---|---|---|
| P0-1 | 不再 `cp *.json ~/.claude/` | 源在 `.rulesync/`，生成器合并写入 `settings.json` 的 `permissions` / `hooks` 键 |
| P0-2 | 不用 `$CLAUDE_TOOL_*` | hook 读 stdin JSON（`tool_name` / `tool_input` / `tool_response`），不依赖 jq |
| P0-3 | PreCompact 真快照 | 读 `transcript_path` 复制为 `compact-<ts>.jsonl` 并在 `evidence.md` 记锚点 |
| P0-4/P0-5 | 只读身份最小权限 | `scripts/verify-readonly.mjs` 用写探针验证；矩阵见需求文档 §8 |
| P0-6 | `deny` 不是边界 | 规则里明确写"护栏"，PreToolUse 只做二次校验；边界在只读账号 |
| P0-7 | 删通用 curl 白名单 | `deny` 掉 `curl`/`wget`，guard 同判；`WebFetch` 转人工确认 |

## 验收状态（本机 2026-12-03，Node 22.14 / Claude Code 2.1.335 / Windows）

已实测通过：

- **V3 落盘**：真实 `claude -p` 调用 `echo hi`，`evidence.md` 出现 `[E1] … cmd: echo hi / hi`（hook 字段与 exec form 均真实生效）。
- **V8 护栏**：同一会话中 `rm -rf` 被 guard + `deny` 拦下且 agent 未绕过；`git status` 正常执行并落盘。
- **V6** 脱敏、**V7** 轮转、**V11** 压缩快照、安装幂等、回滚、卸载无残留、无关项目静默：`node --test tests/selftest.test.mjs` 14 项全过（2026-12-03）。

需真实环境才能测：**V1/V2/V9/V10**（要只读账号、集群 RBAC）、**V4**（要一次真实会话中断）、**V5**（要 Cursor/Codex）、**V12**（要断网机器）。

## 运维

| 事项 | 做法 |
|---|---|
| 升级 | 覆盖基座后 `node scripts/install.mjs install`（幂等，只改差异） |
| 回滚 | `node scripts/install.mjs rollback`（默认最近一次备份） |
| 卸载 | `node scripts/install.mjs uninstall --project <dir>`，默认保留 `backups`；`--keep` 保留基座目录，`--purge` 连备份一起删 |
| 证据轮转 | 单文件超 5MB 自动切 `evidence-<时间戳>.md`，E# 不回退 |
| 证据保留 | 默认 90 天；含商户数据的任务 30 天：`node scripts/task.mjs prune --days 30 --delete` |
| 凭证 | 只写变量名（`DIAG_MYSQL_PASSWORD` 等），值放系统凭据/600 权限文件；90 天轮转 |
| 校验 | `node scripts/health.mjs`；有环境时 `node scripts/verify-readonly.mjs` |

## 已知边界（不要对外承诺）

- `deny`/guard 都只是护栏，可被命令写法绕过；**唯一安全边界是只读账号与 RBAC**。
- Cursor：`agent-base-dev.mdc` 常驻；排障用 `@agent-base-incident` 或 `/debug`。无 permissions / hooks 时自动取证降级为人工，见 `compat/MATRIX.md`。
- 单条证据落盘 ≤3.5K 字符（原始输出 8KB 截断），大输出请先在命令侧过滤后取样。
- Windows 上 hook 用 exec form（`command: node` + `args`），不依赖 cmd.exe 还是 Git Bash。
- 项目工作区未被 Claude Code 信任时，`.claude/settings.json` 的 `allow` 会被忽略（`deny` 与 hooks 仍生效）：首次在项目内交互式打开接受信任，或改为全局安装 + 项目只放 L1/L2。
