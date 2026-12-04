# CHANGELOG

## 0.2.2 — 2026-12-04

对齐 [`docs/目标需求-L1-L3.md`](../docs/目标需求-L1-L3.md)：

- **义务分层**：新增 `05-l1-core` 作为项目 `AGENTS.md` 的 L1 自包含核心；`00-dev-core` 收敛为扩展细节；L2/L3 触发、强制新 chat、腐烂 SOP
- **L2/L3 契约**：`10-work-protocol` 的 `(E#)`/`decisions.md` 按 L2/L3 条件化；L2 附命令 + 关键输出，L3 才要求 E#
- **R3 证据**：已改 → 路径/diff；已验证 → 命令 + 退出码；已查现网 → 命令 + 关键输出（L3 可 E#）
- **账本**：`20-ledger` 恢复时禁止全读 `evidence.md`；无 `.active` 不写 E#（`AGENT_TASK_DIR` 调试例外）
- **模板 / README**：`PROJECT-AGENTS.md` 注入 L1 核心，clone 即用；`install` 标为维护者可选；L2 载体写清
- **自检**：`health` 增加源码/安装版本同步与项目 L1 核心检查；`package.json` 对齐 0.2.2

## 0.2.1 — 2026-12-03

修复评审发现的 P0/P1：

- **安装完整性**：`generateGlobal` 校验基座文件；`task open` 模板缺失直接报错；`generate` 默认只生成 L0，`project==source` 时跳过，不再自复制崩溃
- **verify-readonly 去破坏性**：删除 `FLUSHALL`；Redis 改 5 秒临时 key，MySQL 改 `CREATE TEMPORARY TABLE`，ES 改 `_has_privileges` 只读判定
- **权限收敛**：移除 `Bash(node/cat/head/tail/grep/find/git show)` 广域放行；新增 `kubectl get secret(s)` / `kubectl config view` deny
- **guard 重写**：按首个程序 token 分派，修 `git commit -m "fix curl"` 误杀；新增重定向、`find -exec`、解释器内联代码、敏感路径检查
- **脱敏补全**：Basic/Bearer 凭证、私钥块、Cookie/API Key、JWT
- **排障层分离**：生成 `AGENTS.incident.md`，Claude Code 默认只加载开发层；`/debug` 时再 Read
- **账本**：close 幂等更新 INDEX；prune 用文件最大 mtime；轮转后 E# 不回退；PostToolUse 覆盖 Edit/Write
- **安装/回滚**：备份基座受管文件；`uninstall` 默认保留 backups，`--purge` 才全删
- **只读开户模板**：新增 `provision/`（MySQL / 达梦 / Redis / ES / K8s），与 `verify-readonly` 配套
- **测试**：新增 `tests/selftest.test.mjs`（`node --test tests/selftest.test.mjs`），覆盖 guard/脱敏/轮转/账本/生成/安装

## 0.2.0 — 2026-12-03

**开发人员优先**：提示词分层，对齐业内常见「读→小改→验证」默认人格。

- 新增 `.rulesync/rules/00-dev-core.md`（常驻开发协议）
- 新增 `.rulesync/rules/15-skill-router.md`（`/bsp`、`/buc`、`/coder`、`/debug` 等）
- `10` / `20` / `30` 标为 `incident` 层，非默认加载
- `AGENTS.md` 生成物拆为「开发（默认）」与「事件与排障」两段
- Cursor 生成 `agent-base-dev.mdc`（alwaysApply）与 `agent-base-incident.mdc`（手动 @）；移除旧单文件 `agent-base.mdc`

## 0.1.0 — 2026-12-03

首个可落地版本，按 `../agent-轻量底座-需求文档.md`（v2）实现，逐条对应其 P0/P1 修正。

- 分层：L0 通用协议（`AGENTS.md`，不含 IP/库名/账号）+ L1/L2 项目差异（`templates/PROJECT-AGENTS.md`，≤30 行）
- 单一源：`.rulesync/{rules,permissions.jsonc,hooks.jsonc}`，内置离线生成器，rulesync 仅作可选后端
- 运行时落点：生成 `settings.json` 的 `permissions` / `hooks` 键，不再 `cp *.json ~/.claude/`
- hooks：stdin JSON 解析（无 `CLAUDE_TOOL_*` 假设）、exec form（不依赖 shell）、8KB 截断、脱敏、5MB 轮转、文件锁
- PreCompact：读 `transcript_path` 落 `compact-<ts>.jsonl` 并在 `evidence.md` 记锚点
- 权限：`deny` 定位为误操作护栏（P0-6），删除通用 curl 白名单（P0-7），PreToolUse 二次校验作纵深防御
- 实测修正：文件类规则统一用 `Edit(...)`（Claude Code 会提示 `Write(...)` 不参与文件权限匹配）；项目未受信任时 `allow` 被忽略，README 已注明
- 账本：任务 ID 带随机后缀、open/close/prune、结论回流、指标行
- 安装：备份 + 一键回滚 + uninstall 不残留；生成物带管理块标记
- 兼容：Claude Code 自动；Cursor 仅规则（无 permissions）；Codex 走降级模板（`sandbox_mode = "read-only"`）
