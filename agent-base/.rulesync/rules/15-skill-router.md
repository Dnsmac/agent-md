---
layer: dev
alwaysApply: true
description: 技能快捷键（命中后 Read 对应 SKILL，勿臆造流程）
---

## 技能快捷键

技能根目录默认 `~/.cursor/skills`；环境变量 `AGENT_SKILLS_ROOT` 可覆盖（CodeBuddy / 新公司换路径时用）。

| 用户输入 | 动作 | SKILL 路径 |
|----------|------|------------|
| `/bsp` | **全文 Read**，从 Gate 0 执行；回复首行 `[BSP] 已 Read bsp-orchestrator，Gate 0 起执行。` | `bsp-orchestrator/SKILL.md` |
| `/buc` | 全文 Read；buc-orchestrator | `buc-orchestrator/SKILL.md` |
| `/coder` | 全文 Read；只读深审 | `coder/SKILL.md` |
| `/code-review` | 全文 Read | `code-review/SKILL.md` |
| `/ponytail` | 全文 Read；最小改动 | `ponytail/SKILL.md` |
| `/debug` | 声明进入排障模式 → Claude Code：Read `~/.agent-base/AGENTS.incident.md`；Cursor：`@agent-base-incident`；建议 `node ~/.agent-base/scripts/task.mjs open …` | 无单 SKILL |

**默认（无上述前缀）**：仅遵循 `00-dev-core`，不自动加载 BSP 全文。

Cursor 用户命令与 SKILL 对齐时，可同时 Read `~/.cursor/commands/<同名>.md`（若存在）。