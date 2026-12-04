# 多 agent 兼容矩阵

> 证据态：`[文档]` 官方文档；`[假设]` 未逐条复核，换 agent 前必须实测（对应需求文档 P1-4 / V5）。

| 能力 | Claude Code | Cursor | Codex CLI |
|---|---|---|---|
| 规则读取 | `CLAUDE.md` + `@AGENTS.md` 导入 `[文档]` | `.cursor/rules/*.mdc`（`alwaysApply`）`[假设]` | `AGENTS.md` 原生读取 `[假设]` |
| 权限规则 | `settings.json` → `permissions` `[文档]` | **无等价机制**（只有 allowlist/自动执行开关）`[假设]` | **不支持 permissions** `[文档]` |
| hooks | `settings.json` → `hooks`，stdin JSON + exec form `[实测:字段存在]` | 无 hooks `[假设]` | 无 hooks `[假设]` |
| MCP 配置 | `.mcp.json`（项目） / `~/.claude.json`（用户）`[文档]` | `.cursor/mcp.json` `[假设]` | `config.toml` 的 `[mcp_servers]` `[假设]` |
| 证据落盘 | hook 自动追加 E# | 手动追加 E#（规则要求） | 手动追加 E#（规则要求） |
| 授权护栏 | `deny` + PreToolUse 二次校验 | **无**（只靠 L3 只读身份） | `sandbox_mode` / `approval_policy` |

## 降级策略

- **Cursor**：`agent-base-dev.mdc`（alwaysApply）+ `agent-base-incident.mdc`（`@` / `/debug`）；权限与 hooks 不可用 → 安全边界只剩 L3（只读账号），证据需手工补。
  - 业务仓提交 `agent-base-dev.mdc` 后，Cursor 的 L1 零 `install`；未提交则需维护者 `install --project` 生成。
  - L2 需业务仓提交 `agent-base-incident.mdc`，或维护者本机 `install`；否则 `@agent-base-incident` 不存在。
- **Codex**：复制 `compat/codex/config.toml.template` 到 `~/.codex/config.toml`，用沙箱只读 + 审批策略代替 permissions；证据落盘同样手工。
- 三个 agent 共用同一个账本目录（`tasks/<id>/`）与同一套只读身份，换 agent 不换账本。

## 不可承诺的事

- 任何 agent 下 `deny` 都不是安全边界：`Bash(mysql:*)` 放行的 SQL 由账号兜底，不由规则兜底。
- Codex / Cursor 没有 hook 时，"证据自动落盘"降级为"人工落盘"，这是能力缺失，不是配置问题。
