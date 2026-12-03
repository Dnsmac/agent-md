# 规划 · 禅道 Bug 闭环 MVP

> 状态：**草案 / 未实现**（记录共识，后续有时间再整理落地）  
> 日期：2026-12-03  
> 依赖：`agent-base`（tasks、`/debug`、`conclusion`）+ 禅道 MCP/Skills + 本地业务仓 `/bsp`

## 目标

把禅道 Bug 与本地 Agent 排障、编码、验证、回写串成一条可追溯流水线；**系统 of record 在禅道**，开发纪律在 **agent-base**，不替代禅道工序。

## 流程（共识版）

```text
禅道 Bug#
    → MCP/Skill 拉详情（标题、步骤、环境、附件、指派人、产品/版本）
    → 归一成 bug-intake → tasks/<id>/context.md
    → /debug + @agent-base-incident（可选；多轮/现网建议开 task）
    → 本地业务仓 /bsp 改代码（须 批准修复）
    → CI 或本地验证
    → tasks/<id>/conclusion.md
    → MCP resolve + 备注（人点确认后写回禅道）
```

## 分工

| 环节 | 负责方 | 说明 |
|------|--------|------|
| Bug 主数据、状态机 | 禅道 + MCP/Skill | [禅道 Skills](https://www.zentao.net/book/zentaopms/skills-2315.html) / API 2.0 |
| 开发默认 / 加严 | `agent-base` | `00-dev-core`；大改用 `/bsp` |
| 会话留痕 | `tasks/` | `context` → … → `conclusion` |
| 写回 resolve | MCP | **必须人工确认**后再调用 |

## 落仓时建议新增（届时再做）

| 项 | 位置（建议） | 说明 |
|----|--------------|------|
| `bug-intake` 字段约定 | `agent-base/tasks/_template/` 或 `workflows/` | 与禅道字段映射表 |
| `task.mjs intake` | `agent-base/scripts/` | `intake --zentao <id>` 或 `--paste <file>` |
| Skill/MCP 配置说明 | 本 doc 附录 | `ZENTAO_URL`、`ZENTAO_TOKEN` 等 |
| 回写 checklist | `conclusion.md` 尾 | 验证结果、构建号、禅道备注草稿 |

## 明确不做（本 MVP）

- 自研禅道替代、无人值守自动关单
- 把 MCP 写进 `agent-base` 核心 install（作为可选工作流层）

## 参考

- 禅道 AI / 工序（缺陷闭环）：https://www.zentao.net/book/zentaopms/2520.html  
- 社区模式：MCP 管禅道，代码仓由 Agent 改，再 `resolve`（见 zentao-helper 类项目）

## 关联

- 底座使用：`agent-base/README.md`  
- 需求一条龙 MVP：另文规划（未写）