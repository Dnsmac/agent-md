---
layer: incident
alwaysApply: false
description: 磁盘任务账本。与 10-work-protocol 同时启用。
---

> **非开发默认**：多轮线上排障或 `/debug` 后使用。单次本地改代码不必开 `tasks/`。

## 账本位置

项目根 `tasks/.active` 指向当前任务 ID，任务目录 `tasks/<id>/` 有 5 个文件。每轮开工先重读账本，不依赖上下文记忆。

| 文件 | 谁写 | 规则 |
|---|---|---|
| context.md | 用户 | 只填一次，变更追加；不替用户编造业务事实 |
| hypotheses.md | Agent | H1..Hn + open/confirmed/refuted/blocked + 证据 ID，不删历史 |
| evidence.md | hook 自动 | E1..En 只追加，不写结论；8KB 截断、脱敏、5MB 轮转 |
| decisions.md | Agent/用户 | 已确认事实、`[A#]` 授权条目、已排除项 |
| conclusion.md | Agent | 结项：根因 + E-ID + 动作 + 遗留项 + 指标行 |

## 证据与结论

- 证据由 hook 落盘，格式 `[E#] 时间 · 工具 · 关键输出`；手工补证据沿用同一编号序列，不重号。
- 结论必须引用存在的 E-ID；引用不存在的证据即无效结论，无证据的断言标"未证实"。
- 会话恢复顺序：`context.md` → `hypotheses.md` → `evidence.md` 尾部 → `decisions.md`，先复述当前假设与已排除项再继续。
