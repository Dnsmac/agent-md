# Agent 轻量底座（agent-base）

**目标需求**：[`../docs/目标需求-L1-L3.md`](../docs/目标需求-L1-L3.md)（义务分层 + R1/R2/R3）。工程细节与 P0 修正：[`../agent-轻量底座-需求文档.md`](../agent-轻量底座-需求文档.md)（v2）。

**定位：开发人员优先；团队默认零安装。**

| 层 | 谁 | 要什么 |
|---|---|---|
| **L1** | 全员 | Claude/AGENTS.md：项目 `AGENTS.md`（≤30 行，**自包含 L1 核心**）；Cursor：提交 `.cursor/rules/agent-base-dev.mdc`（生成物）→ **clone 即开发** |
| **L2** | 读现网数据时 | 新 chat + 本机已 `install` 或业务仓已提交 `AGENTS.incident`（`@agent-base-incident`）+ 只读账号（`provision/`） |
| **L3** | 多轮留痕 | 维护者本机 **`install` + `task open`** → hooks 记 E#（**非**新人必做） |

> L1 生成一次后即自包含，不依赖全局安装。L2 的 incident 文件不是零安装：要么维护者 `install`，要么把 `agent-base-incident.mdc` / `AGENTS.incident.md` 提交到业务仓。
> 若业务仓已有 `CLAUDE.md`，确保其中一行 `@AGENTS.md`：Claude Code 优先 `CLAUDE.md`，有 `CLAUDE.md` 时不会自动读 `AGENTS.md`。

把 **R1 授权** 放环境只读；**R2 记忆** 放磁盘（L3 账本 / 换会话读切片）；**R3 复核** 靠 diff + 项目验证命令 + 可选 E#。  
无服务端、无常驻进程；L3 依赖 Node（仅维护者装一次）。

## 三件事与三个落点（主要在 L2/L3）

| 不可靠的东西 | 底座的做法 | 落点 |
|---|---|---|
| 授权 | 只读身份是唯一边界；`deny`/`ask` 只当误操作护栏 | 账号/RBAC（L2）+ `settings.json` permissions |
| 记忆 | L3：读账本切片 + PreCompact 快照；L1：换会话 + 短 `AGENTS.md` | `tasks/<id>/*.md` |
| 配置 | 只改 `.rulesync/`，生成到各 agent | 内置生成器（离线），rulesync 可选 |

## 开发者（L1，默认）

1. Clone 业务仓，确认有 **`AGENTS.md`**（由 `templates/PROJECT-AGENTS.md` + L1 核心生成一次，已自包含）；Cursor 用户还需业务仓提交 `.cursor/rules/agent-base-dev.mdc`。
2. 用 Cursor / Claude 正常开发；本地 BUG、需求、实现 **不必** `install`、**不必** `task open`。
3. **读现网前**：确认本机已 `install` 或业务仓已提交 incident 文件；新开 chat，首条写「现网只读 + 本轮要证什么」→ `@agent-base-incident`（或 Read `AGENTS.incident.md`）。
4. 会话变钝或 agent 漂了 → **新 chat**，附路径列表；在同一长会话里不要堆规则全文。

## 维护者（L3 可选）· 快速开始

```powershell
# Windows：全局安装（通用规则 + hooks + 权限护栏；Cursor mdc 由 --project 生成）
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
> 回归测试：`node --test tests/selftest.test.mjs`（14 项）。

## L3 日常（仅 `tasks/.active` 存在时）

1. 用户填 `tasks/<id>/context.md`（只填一次，变更追加）。
2. **新 chat** 首条：Read `context.md` → `hypotheses.md` → `decisions.md`（勿全读 `evidence.md`）。
3. 只读取证，PostToolUse hook 自动追加 `evidence.md`（E#，8KB 截断、脱敏、5MB 轮转）。
4. 输出三类之一：带 E# 的结论 / 写授权阻塞 / 信息缺口。
5. `task close`：写 `conclusion.md`；可选 `promote` 回流稳定结论到项目 `AGENTS.md`。

## 目录

```
agent-base/
├── VERSION / CHANGELOG.md      # 版本与回滚依据
├── AGENTS.md                   # 基座通用层（L0 载体；与义务层 L1–L3 不是同一维度）
├── AGENTS.incident.md          # 排障层（生成物，默认不加载，/debug 时 Read）
├── .rulesync/                  # 唯一源：改这里
│   ├── rules/*.md              #   05 L1 核心；00/15 开发扩展；10/20/30 事件层 → AGENTS.md / .cursor/rules
│   ├── permissions.jsonc       #   → settings.json 的 permissions
│   └── hooks.jsonc             #   → settings.json 的 hooks（exec form，不依赖 shell）
├── hooks/
│   ├── append-evidence.mjs     # PostToolUse：stdin JSON → 截断/脱敏/加锁/轮转
│   ├── precompact-snapshot.mjs # PreCompact：读 transcript_path 落快照
│   └── guard-write.mjs         # PreToolUse：高危命令 deny/ask（纵深防御）
├── tasks/_template/            # 账本 5 文件
├── templates/PROJECT-AGENTS.md # L1 项目差异（≤30 行，含验证命令）
├── scripts/                    # generate / install / task / health / verify-readonly
├── compat/                     # 多 agent 矩阵 + Codex 降级模板
├── provision/                  # MySQL/达梦/Redis/ES/K8s 只读开户模板
├── mcp/.mcp.json.template      # MCP 接入模板（${VAR} 展开，无明文）
└── tests/                      # node --test 回归
```

**L0 不含 IP / 库名 / 账号**；这些只出现在项目的 `AGENTS.md`（≤30 行）里，所以基座装到任意项目都不会串环境。

> 命名：**L0 = 载体层**（`AGENTS.md` 生成物）；**L1–L3 = 义务层**。两者不是层级递进关系，文档里不要混用。

## 与需求文档 P0 修正的对应

| 编号 | 修正 | 本仓实现 |
|---|---|---|
| P0-1 | 不再 `cp *.json ~/.claude/` | 源在 `.rulesync/`，生成器合并写入 `settings.json` 的 `permissions` / `hooks` 键 |
| P0-2 | 不用 `$CLAUDE_TOOL_*` | hook 读 stdin JSON（`tool_name` / `tool_input` / `tool_response`），不依赖 jq |
| P0-3 | PreCompact 真快照 | 读 `transcript_path` 复制为 `compact-<ts>.jsonl` 并在 `evidence.md` 记锚点 |
| P0-4/P0-5 | 只读身份最小权限 | `scripts/verify-readonly.mjs` 用写探针验证；矩阵见需求文档 §8 |
| P0-6 | `deny` 不是边界 | 规则里明确写"护栏"，PreToolUse 只做二次校验；边界在只读账号 |
| P0-7 | 删通用 curl 白名单 | `deny` 掉 `curl`/`wget`，guard 同判；`WebFetch` 转人工确认 |

## 验收状态（本机 2026-12-04，Node 22.14 / Claude Code 2.1.335 / Windows）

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
