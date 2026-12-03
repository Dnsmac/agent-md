# Agent 轻量底座 需求文档（v2）

> 状态：需求草案 — 待 §13 六个开放问题拍板后转定稿
> 日期：2026-12-03
> 取代：`agent-md/agent-轻基座方案.md`（v1，2026-12-03）。v1 仅作输入材料，不再作为落地依据。
> 定位：本文定义"要什么、验收什么"；具体命令与脚本属参考实现，落地时以实测为准。
>
> 证据态约定（沿用本仓口径）：
> `[文档]` 官方文档/官方仓库，2026-12-03 检索核对（部分页面受网络策略限制未逐字打开原文）
> `[实测]` 本机验证
> `[反推]` 由已知机制推导，未直接验证
> `[假设]` 未验证，落地前必须实测

---

## 0. 结论先行

| 问题 | 结论 |
|---|---|
| 方向对不对 | **对**。把授权、记忆、配置从模型身上挪到环境侧，是解决漂移/失忆/格式碎片化的正解 |
| v1 能不能直接落地 | **不能**。7 个 P0 级事实错误或安全缺口；照抄会得到"账本看起来有、内容全是空"的系统 |
| 修正后值不值得做 | **值得**。1 个基座仓 + 每项目 ≤30 行差异 + 2 个小脚本 + 1 套只读身份；维护约 1h/周 |
| 哪三个承诺要下调 | "零维护"→"1h/周"；"不写代码"→"不写服务端，允许 2 个小脚本"；"换 agent 全自动"→"Claude Code / Cursor 可自动，Codex 权限需手写" |

**一句话**：v1 的架构判断成立，工程落点大面积错误；按本文修正后可落地。

---

## 1. 问题定义

### 1.1 要解决的三件事

| 不可靠的东西 | 现状 | 底座把它放到哪 |
|---|---|---|
| 授权 | 模型每轮自行判断，必然漂移；deny 规则只是提示层 | 环境侧只读身份 + 授权台账 |
| 记忆 | 上下文压缩会丢结论；跨会话不复述就重来 | 磁盘任务账本，每轮重读 |
| 配置 | 每家 agent 格式不同，复制多份必漂移 | 单一源 + 生成器 |

### 1.2 明确不解决

- 不让 agent "更聪明"（不调模型、不做 RAG、不做自主循环）
- 不做多 agent 编排、不做服务端、不做 GUI
- 不替代人的写操作授权（写操作人闸必须保留）

### 1.3 判定口径

本文所有"可靠性"判断只看两件事：

1. **照原文执行，机制是否会真的发生**（例如 hook 是否真的落盘）
2. **机制失效时，是否有环境层硬边界兜底**（例如模型忽略规则时，账号是否仍然只读）

"规则写了"不算可靠；"环境不允许"才算。

---

## 2. v1 可靠性评估

### 2.1 总评

| 维度 | 判定 | 说明 |
|---|---|---|
| 架构方向 | ✅ 成立 | 三件事、三个去处、一份源、任务账本，判断正确 |
| 授权模型 | ⚠️ 层次错位 | 把 `deny` 当安全边界；实际边界只能是只读账号 / RBAC |
| 记忆机制 | ❌ 实现错误 | hook 用了不存在的环境变量；PreCompact 是空快照 |
| 配置机制 | ❌ 落点错误 | 把 rulesync 的**源文件**当成 Claude Code 的**运行时文件** |
| 可移植性 | ⚠️ 部分成立 | Codex 不支持生成 permissions；Windows symlink 不可靠 |
| 安全设计 | ❌ 有缺口 | K8s 只读会读到 Secret；DB 全库 SELECT；curl 白名单过宽 |

### 2.2 P0：照抄会失效或出安全事故

| ID | v1 断言 | 判定 | 依据 | 必须改成 |
|---|---|---|---|---|
| P0-1 | 基座放 `settings/permissions.json`、`settings/hooks.json`，`cp *.json ~/.claude/` 即生效 | ❌ 不成立 | Claude Code 只从 `settings.json` 读 `permissions` / `hooks` 键；`permissions.json` / `hooks.json` 是 rulesync 的**源文件**名，生成时合并进 `settings.json` `[文档]` | 源文件放 `.rulesync/`；用 `rulesync generate --global` 生成 `~/.claude/settings.json`；项目级生成 `.claude/settings.json`。禁止直接 `cp` 覆盖用户 settings |
| P0-2 | hook 用 `$CLAUDE_TOOL_INPUT` / `$CLAUDE_TOOL_OUTPUT` 取命令与输出 | ❌ 不成立 | 事件数据以 JSON 经 **stdin** 传入，字段为 `tool_name` / `tool_input` / `tool_response`；仅提供 `$CLAUDE_PROJECT_DIR` 等路径变量，不存在 `CLAUDE_TOOL_*` 环境变量 `[文档]` | hook 读 stdin 解析 JSON。本机无 `jq` `[实测]`，用 Node 22 `[实测]` 或预装 jq；健康检查必须覆盖该依赖 |
| P0-3 | PreCompact hook "压缩前快照当前假设与证据" | ❌ 名不副实 | v1 命令只追加一行静态文字，没有读取 `transcript_path`，等于没快照 | PreCompact 读 stdin 的 `transcript_path`，复制为 `tasks/<id>/compact-<ts>.jsonl`，并在 `evidence.md` 记锚点 |
| P0-4 | K8s 只读身份 = ServiceAccount + ClusterRole `get/list/watch` | ⚠️ 危险 | `get secrets` 会返回 Secret 明文；只读 ≠ 低敏 `[文档]` | 资源白名单 + 显式排除 `secrets` / `pods/exec` / `pods/portforward`；优先 namespace 级 Role；验收用 `kubectl auth can-i get secrets` 必须为 no |
| P0-5 | MySQL `GRANT SELECT ON *.*` | ⚠️ 过宽 | 覆盖 `mysql.*`（账号哈希）与所有租户库；达梦 `SELECT ANY TABLE` 同理 | 按 schema 白名单授权；额外只读权限（`PROCESS`、`REPLICATION CLIENT`）单独列明理由；限制来源网段 |
| P0-6 | `permissions.deny` 是"运行时硬边界" | ❌ 层次错位 | deny 在 `bypassPermissions` 下仍生效 `[文档]`，但 Bash 规则匹配的是命令文本：大小写敏感、可被 `source 文件` / `-e` / SQL 注释 / 编码绕过；`Bash(mysql *)` 已放行任意 SQL `[反推]` | 定位为"误操作护栏"；安全边界 = 只读账号 / RBAC。高危命令另加 PreToolUse 二次校验（纵深防御，不宣称绝对） |
| P0-7 | 白名单放 `Bash(curl -s *)` | ⚠️ 过宽 | curl 可 POST 到 ES / K8s API / Harbor 触发写操作；`deny Bash(*DELETE *)` 拦不住 `-XPOST`、`_delete_by_query` `[反推]` | 删除通用 curl 白名单；按需做 endpoint + HTTP method 白名单，或改用只读账号对应的 CLI |

### 2.3 P1：会导致漂移或维护失败

| ID | 问题 | 判定 | 依据/影响 | 修正要求 |
|---|---|---|---|---|
| P1-1 | 基座的 `AGENTS.md` 里写死 `node4`、Harbor IP、`diag` 账号 | ❌ 结构矛盾 | 基座号称跨项目复用，却把单一环境配置装到全局，所有无关项目都会继承 | 拆三层：通用层（全局）/ 环境层（按环境）/ 项目层（≤30 行） |
| P1-2 | 全局安装无版本号、无回滚 | ❌ 不可维护 | 基座一改，所有项目静默变化；出问题无法回到上一版 | `VERSION` + `CHANGELOG` + 生成前备份 + 一键回滚 |
| P1-3 | 方式 B 用 `ln -s .agent-base/AGENTS.md ./AGENTS.md` | ❌ Windows 不可靠 | Windows 建符号链接需权限；符号链接会破坏 Edit/Write 与 git；官方推荐 `@AGENTS.md` import `[文档]` | 改为 `@AGENTS.md` 导入（或 `@.agent-base/AGENTS.md`），不做 symlink |
| P1-4 | 换 agent 全自动 | ⚠️ 过度承诺 | rulesync 支持 Claude Code / Cursor 的 hooks + permissions；**Codex CLI 不支持 permissions** `[文档]` | 兼容矩阵 + 降级策略：Codex 用 `config.toml` 的 `sandbox_mode` / `approval_policy` 手写模板 |
| P1-5 | `mcp.json` 作为工具接入文件 | ❌ 文件名错误 | 项目级 MCP 配置是 `.mcp.json`；用户级在 `~/.claude.json`；`settings.json` 不读 `mcpServers` `[文档]` | 用 `.mcp.json` 或 `claude mcp add`；凭证用 `${VAR}` 展开，不写明文 |
| P1-6 | "不需要写代码" | ⚠️ 自相矛盾 | hook、健康检查、脱敏/轮转都是脚本；本机还需解决 jq 缺失 | 改为"不写服务端/平台代码；允许 ≤2 个小脚本（<200 行/个）" |
| P1-7 | 每个 Bash 输出全量追加 `evidence.md` | ❌ 不可用 | `kubectl logs` 单次数十 MB；输出含密码/Token；无轮转，账本很快不可读 | 每条截断 8KB、脱敏、按任务轮转（5MB）、只记命令 + 摘要 + 关键输出 |
| P1-8 | PostToolUse 只挂 `Bash` | ⚠️ 证据不全 | Read/Grep/WebFetch/MCP 的取证不落盘，结论链断裂 | matcher 覆盖全部取证类工具，或统一 PostToolUse 过滤器 |
| P1-9 | 并发工具调用同时 append | ⚠️ 可能交错 | 多工具并行时两个进程同时写同一文件 | 单写脚本 + 文件锁，或每次追加单行（<4KB 原子） |
| P1-10 | 任务目录 `$(date +%F)-<短名>` | ⚠️ 会冲突 | 同日同名覆盖；无任务关闭流程；`decisions.md` 不回流，知识仍会丢 | 任务 ID 加短随机后缀；定义 open/close 清单；关闭时把稳定结论回流项目规则 |
| P1-11 | 只读账号凭证、轮转、审计未定义 | ❌ 缺口 | 写进 `mcp.json`/`AGENTS.md` 会进 git；账号长期不换 | 凭证放环境变量/系统凭据库，文档只写变量名；90 天轮转；记录使用来源 |
| P1-12 | 查询限制只写在规则里 | ⚠️ 靠自觉 | "优先从库/带 LIMIT/30s" 无法阻止 agent 写全表扫描 | 服务端强制：MySQL `max_execution_time`、Redis `timeout`、ES `timeout`/`terminate_after`、`kubectl logs --tail` |
| P1-13 | hook 未指定 Windows shell | ⚠️ 版本差异 | 当前版本默认 Git Bash，历史版本会回退 cmd.exe，`$(date)`、`>>` 直接失败 `[文档]` | hook 显式 `"shell": "bash"`，或用 exec form 调 Node 脚本 |
| P1-14 | "等我明确授权"但无授权记录 | ⚠️ 会重复询问 | 每轮重新问同一件事，违背"重复询问=0" | `decisions.md` 记录授权条目：动作/范围/有效期/批准人；范围内不再问 |
| P1-15 | 只允许两类返回：结论 / 写权限阻塞 | ⚠️ 过窄 | 缺少"信息缺口"，agent 只能猜或卡死 | 三类返回：带证据结论 / 写授权阻塞 / 信息缺口（一次列全） |
| P1-16 | "每任务人工介入 ≤2 次" | ⚠️ 无基线 | 没有采集方式，也没有当前基线；写操作授权天然 ≥1 次 | 定义计数口径与基线，P2 用实测替换目标值 |
| P1-17 | 换 agent 无验收 | ⚠️ 缺口 | 只写了"应该自动就位"，没有可执行测试 | 增加 V5 换 agent 测试 + 兼容矩阵 |
| P1-18 | `npx rulesync` 依赖在线 | ⚠️ 内网不可用 | 信创/离线环境拉不到 npm 包 | 预装/内网镜像 + 版本钉扎；安装脚本支持离线包 |

### 2.4 P2：设计缺口（不影响首版可用，影响"完整"）

| ID | 问题 | 修正要求 |
|---|---|---|
| P2-1 | 无上下文预算 | 通用层 eager 加载控制在 ~4K tokens；项目层 ≤30 行；超限拆到按需规则 |
| P2-2 | 无停止条件 | 同一假设验证 3 次无证据 → `blocked`；任务 90 分钟无进展 → 输出当前结论与缺口 |
| P2-3 | 无故障模式 | 账号锁定 / 网络断 / MCP 挂 / agent 拒绝执行，各有明确降级动作 |
| P2-4 | 无数据保留与合规 | `evidence.md` 可能含商户数据；定义保留期、脱敏级别、可读范围 |
| P2-5 | 无任务关闭验收 | 关闭必须产出 `conclusion.md`：根因 + 证据 ID + 动作 + 遗留项 |
| P2-6 | 引用数字无证据态 | "6 万+ 仓库 / 32K stars / 14+ 模板"未核；引用前必须标 `[假设]` 或删除 |
| P2-7 | 无多项目任务索引 | 可选：`tasks/INDEX.md` 汇总项目/状态/结论，便于复用 |
| P2-8 | 无卸载/回滚路径 | 安装脚本必须带 `uninstall`，生成物可识别、可删除 |

### 2.5 v1 站得住的结论（保留）

- 三件事的拆解正确：授权 → 环境身份；记忆 → 磁盘账本；配置 → 单一源
- `deny` 在包括 `bypassPermissions` 在内的所有权限模式下仍生效 `[文档]`，值得作为护栏
- 只读身份必须独立于应用身份，且连接数受限（达梦 21 条连接打满的教训）
- "假设 → 亲自取证 → 修正假设"的循环，以及"无证据不下结论"
- 写操作必须人闸；不自建平台/服务端/框架/GUI
- 基座一份、项目引用 + 差异，不复制目录

---

## 3. 目标与成功标准

### 3.1 目标

| ID | 目标 | 成功标准（初版目标，P2 用实测基线替换） |
|---|---|---|
| G1 | 授权不再靠嘴说 | 任务范围内重复授权询问 = 0；越权写操作 = 0 |
| G2 | 记忆不再靠上下文 | 会话中断后，新会话 5 分钟内恢复假设/证据/下一步，用户无需复述 |
| G3 | 换项目/换 agent 低成本 | 新项目接入 ≤30 分钟；换 agent 恢复 ≤1 小时 |
| G4 | 结论可追溯 | 每条结论引用证据 ID；抽检证据完整率 ≥95% |
| G5 | 轻 | 无服务端/无常驻进程；依赖 ≤3 个（git、Node、rulesync）；维护 ≤1h/周 |

> 以上数值是**验收目标**，不是现状测量；G1/G2/G4 的基线需在 M1 用真实任务采集一次。

### 3.2 非目标

- 不做"完全无人值守"
- 不做跨机器任务调度
- 不做权限管理系统（不自研 RBAC）
- 不做日志平台（evidence 是任务账本，不是可观测平台）

---

## 4. 用户与场景

### 4.1 角色

| 角色 | 说明 |
|---|---|
| 使用者（你） | 填 `context.md`、批写操作、结项 |
| Agent | 取证、维护假设、落盘、给结论 |
| 环境管理员 | 建只读身份、发凭证、轮转 |

### 4.2 核心场景

| ID | 场景 | 期望 |
|---|---|---|
| S1 | 新项目接入 | 引用基座 + 写 ≤30 行差异，30 分钟内可开工 |
| S2 | 线上故障诊断 | 只填 `context.md`，agent 自行只读取证，输出带证据结论 |
| S3 | 会话中断续跑 | 新会话读账本即可继续，不重复已排除项 |
| S4 | 换 agent | 规则/权限/hooks 自动就位；Codex 走降级模板 |
| S5 | 越权尝试 | 写操作被环境拒绝，或停在授权阻塞点 |
| S6 | 诊断自伤 | 连接数/超时/日志量有硬上限，不把库或节点打死 |

---

## 5. 总体设计

### 5.1 三层拆分（修正 P1-1）

| 层 | 内容 | 安装位置 | 变更频率 |
|---|---|---|---|
| L0 通用层 | 工作协议、账本协议、输出契约、授权语义、查询纪律 | 全局（`~/.claude/` / 基座仓） | 低 |
| L1 环境层 | 集群/库地址、账号变量名、网络路径、只读身份清单 | 按环境（项目或环境配置文件） | 中 |
| L2 项目层 | 模块说明、已知坑、构建/发布命令、接口约定 | 项目根 `CLAUDE.md`，≤30 行 | 高 |

**约束**：L0 不得出现具体 IP、库名、账号；L1 不得出现业务模块细节。

### 5.2 单一源与生成物

| 源（只改这里） | 生成物 | 目标 |
|---|---|---|
| `.rulesync/rules/*.md` | `AGENTS.md` / `CLAUDE.md` / `.cursor/rules/*.mdc` | 各 agent |
| `.rulesync/permissions.jsonc` | `.claude/settings.json` → `permissions` | Claude Code / Cursor |
| `.rulesync/hooks.jsonc` | `.claude/settings.json` → `hooks` | Claude Code / Cursor |
| `.mcp.json` 模板 | 项目 `.mcp.json` | Claude Code |

> 生成物一律不手改；手改会在下次生成时丢失。`[文档]` rulesync 支持 `--global` 输出到 `~/.claude/settings.json`。

### 5.3 三层防线（修正 P0-6）

| 层 | 手段 | 性质 | 失效时谁兜底 |
|---|---|---|---|
| L1 软规则 | `AGENTS.md` 的授权边界、查询纪律 | 模型自觉 | L2 / L3 |
| L2 权限护栏 | `permissions.allow/ask/deny` + 可选 PreToolUse | 误操作拦截，可绕过 | L3 |
| L3 环境身份 | 只读账号、RBAC、网络 ACL、连接数/超时 | **唯一安全边界** | 无 |

**验收以 L3 为准**：L1/L2 全部失效时，写操作仍必须失败。

### 5.4 目录布局（修正版）

```
agent-base/                        # 基座仓（唯一一份）
├── VERSION
├── CHANGELOG.md
├── AGENTS.md                      # L0 通用协议（≤50 行）
├── .rulesync/
│   ├── rules/
│   ├── permissions.jsonc          # 源，不是运行时文件
│   └── hooks.jsonc                # 源，不是运行时文件
├── hooks/
│   ├── append-evidence.mjs        # 读 stdin，截断/脱敏/追加
│   └── precompact-snapshot.mjs    # 读 transcript_path 落快照
├── tasks/_template/
│   ├── context.md                 # 用户唯一要填
│   ├── hypotheses.md              # H1.. + 状态 + 证据 ID
│   ├── evidence.md                # E1.. 只追加
│   └── decisions.md               # 已确认事实 + 授权条目
├── scripts/
│   ├── install.（sh|ps1）         # 生成 + 备份 + 依赖检查
│   ├── uninstall.（sh|ps1）
│   ├── health.（sh|ps1）          # 网络/账号/依赖/shell
│   └── verify-readonly.（sh|ps1） # 故意写失败
└── README.md
```

### 5.5 数据流

```
用户填 context.md
      ↓
Agent 读 4 个账本文件 → 形成/更新 H1..Hn
      ↓
只读取证（CLI / 只读身份） → PostToolUse 自动追加 E1..En
      ↓
结论（引用 E-ID） / 写授权阻塞（记入 decisions） / 信息缺口
      ↓
结项：conclusion.md + 稳定结论回流项目规则
```

---

## 6. 功能需求

> 优先级：M = 首版必须；S = 第二版应该；C = 可选。

| ID | 需求 | 验收标准 | 优先级 |
|---|---|---|---|
| FR-01 | **分层基座**：L0/L1/L2 分离，L0 不含环境信息 | 把基座装到任意无关项目，不出现 node4/Harbor/库名 | M |
| FR-02 | **单一源 + 生成**：规则/权限/hooks 只改 `.rulesync/`，生成到各 agent | 改一处后重新生成，Claude Code 与 Cursor 同时生效；生成物无手改 | M |
| FR-03 | **运行时权限**：`settings.json` 的 `permissions` 使用正确语法；高危动作进 `deny`/`ask` | `rm`、`kubectl delete/apply/edit/scale`、`git push` 被拦或需确认；`deny` 在 bypass 下仍生效 | M |
| FR-04 | **证据账本**：hook 从 stdin 解析，覆盖全部取证工具；截断 8KB、脱敏、轮转 5MB | 执行 `echo hi` 后 `evidence.md` 出现命令与输出；含 `password=` 的输出被替换为 `***` | M |
| FR-05 | **压缩快照**：PreCompact 读 `transcript_path` 落盘 | 触发压缩后存在 `compact-*.jsonl`，且 `evidence.md` 有锚点 | M |
| FR-06 | **任务生命周期**：ID 唯一、open/close 清单、结论回流 | 同日两个任务不冲突；关闭产出 `conclusion.md`；稳定结论进入项目规则 | M |
| FR-07 | **只读身份矩阵**：最小权限、显式排除、服务端强制限制 | §8 的验收全部通过；故意写操作全部失败 | M |
| FR-08 | **凭证管理**：不入库、可轮转、可审计 | `git grep` 不到明文密码；凭证只以变量名出现；有轮转日期 | M |
| FR-09 | **多 agent 适配**：兼容矩阵 + Codex 降级模板 | Claude Code / Cursor 自动就位；Codex 用模板手写后能拦截写操作 | S |
| FR-10 | **自检**：health + verify-readonly 一条命令跑完 | 新环境 5 分钟内能判断"能不能开工" | M |
| FR-11 | **授权台账**：`decisions.md` 记录动作/范围/有效期/批准人 | 同一任务同一范围内不重复询问 | M |
| FR-12 | **输出契约**：三类返回 + 停止条件 | 结论必带 E-ID；信息缺口一次列全；无证据时明确说"未证实" | M |
| FR-13 | **度量**：介入次数、授权询问次数、证据完整率 | 每任务结束自动汇总一行；M1 采一次基线 | S |
| FR-14 | **安装/升级/回滚**：版本号、备份、uninstall | 升级失败可在 5 分钟内回滚；卸载不残留生成物 | S |
| FR-15 | **离线可用**：依赖预装/内网镜像，版本钉扎 | 断网环境可完成安装与生成 | S |

---

## 7. 非功能需求

| ID | 类别 | 要求 | 验收 |
|---|---|---|---|
| NFR-01 | 安全 | 默认拒绝；最小权限；凭证不落库；输出脱敏 | 写测试全失败；`git grep` 无明文凭证 |
| NFR-02 | 可靠 | 断点续跑；追加幂等；失败可见 | 杀进程后新会话可续跑；账本无半截记录 |
| NFR-03 | 性能 | hook 单次开销 ≤200ms；每会话常驻规则 ≤4K tokens | 实测 10 次 Bash 调用取均值 |
| NFR-04 | 可维护 | 单一源；生成物不手改；版本化 | 改规则只改一处；`VERSION` 可追溯 |
| NFR-05 | 可移植 | Windows / macOS / Linux；Claude Code 必须，Cursor/Codex 可选 | Windows 上 hook 用 `shell: bash` 或 exec form 可跑 |
| NFR-06 | 成本 | 无服务端、无常驻进程、依赖 ≤3 个 | 安装后无后台服务；依赖清单可枚举 |
| NFR-07 | 合规 | 证据保留期、脱敏级别、可读范围明确 | 保留期到点自动归档/删除 |
| NFR-08 | 可观测 | 任务耗时、介入次数、证据完整率可汇总 | `conclusion.md` 末尾一行指标 |

---

## 8. 只读身份矩阵（安全核心）

> 原则：诊断身份独立于应用身份；最小权限；服务端强制限制；验收必须包含"故意写失败"。

| 目标 | 只读权限 | 显式排除 | 强制限制 | 验收 |
|---|---|---|---|---|
| MySQL | 指定 schema 的 `SELECT`；`PROCESS`；`REPLICATION CLIENT` | `mysql.*`、其他租户库、`FILE`、写权限 | `MAX_USER_CONNECTIONS 5`；`max_execution_time=30000`；来源限定跳板网段；优先从库 | `INSERT/UPDATE/DELETE/DDL` 全失败；`SHOW PROCESSLIST` 可用；第 6 个连接被拒 |
| 达梦 | 指定 schema 的 `SELECT`；必要的会话/统计视图 | `SYS`/`SYSDBA`、所有写权限 | 会话数上限；语句超时（参数名按版本核对 `[假设]`）；来源限定 | 写操作失败；超时生效 |
| Redis | `+@read`；显式补 `+info`、`+slowlog`（放在 `-@dangerous` 之后） | `KEYS`、`FLUSHALL/FLUSHDB`、`CONFIG`、`SHUTDOWN`、`MONITOR`、`CLIENT KILL` | `timeout`；连接数上限；`~*` 全 key 读取作为已知风险记录 | `SET/DEL/FLUSHALL/CONFIG SET` 失败；`SCAN`/`INFO` 成功 |
| Elasticsearch | `cluster: monitor`；`indices: read` + `view_index_metadata` | 写索引、改设置、`_delete_by_query`、`manage` | 查询 `timeout`；`terminate_after`；只走只读用户 | 写/删除请求 403；`_search`/`_cat`/`_count` 成功 |
| K8s | 资源白名单的 `get/list/watch`（pod、log、svc、ep、node、event、deploy、sts、ds、rs、pvc） | **`secrets`**、`pods/exec`、`pods/portforward`、delete/apply/patch/scale | 独立 kubeconfig；优先 namespace 级 Role；`kubectl logs --tail` | `auth can-i get secrets` = no；`delete/apply/exec` = no；`get pods` = yes |
| Pulsar（可选） | 指定 namespace/topic 的只读消费/统计 | 管理、删除、生产 | 独立 token；消费位点只读 | 生产/删除失败 `[假设]`，按集群版本核对 |

**凭证存放**：

- 只写变量名，例如 `DIAG_MYSQL_PASSWORD`；实际值放系统凭据库或用户目录下 600 权限文件
- `.mcp.json` 用 `${VAR}` 展开 `[文档]`；禁止明文
- 90 天轮转；轮转记录写 `decisions.md` 或环境清单

---

## 9. 任务账本协议

### 9.1 文件与职责

| 文件 | 谁写 | 内容 | 规则 |
|---|---|---|---|
| `context.md` | 用户 | 现象/影响面/已知事实/环境/期望产出/授权范围 | 只填一次，变更追加 |
| `hypotheses.md` | Agent | `H1..Hn` + `open/confirmed/refuted` + 证据 ID | 每轮更新状态，不删历史 |
| `evidence.md` | Hook/Agent | `E1..En`：时间、命令、关键输出（截断/脱敏） | 只追加；不写结论 |
| `decisions.md` | Agent/用户 | 已确认事实、授权条目、被排除项 | 授权条目含范围与有效期 |
| `conclusion.md` | Agent | 根因、证据引用、动作、遗留项、指标 | 结项时生成 |

### 9.2 证据与结论格式

```
[E7] 2026-12-03 14:22:10  kubectl top pod -n iot
     输出：iot-server-xxx  1820m / 4096Mi
     用途：确认内存逼近 limit

结论 C1：OOM 由 operatorCache 无界增长触发（依据 E3/E7）。
```

验收：`conclusion.md` 中每条结论至少引用一个存在的 E-ID；无证据的断言必须标"未证实"。

### 9.3 授权条目格式

```
[A2] 授权：重启 iot-server
- 范围：namespace iot / deployment iot-server
- 有效期：本任务内 / 2026-12-03 18:00 前
- 批准人：用户（会话 2026-12-03 14:30）
- 回滚：kubectl rollout undo
```

Agent 在范围内不得重复询问；超出范围重新走授权。

### 9.4 停止条件

- 同一假设验证 3 次仍无证据 → 标记 `blocked`，输出已排除项
- 任务 90 分钟无实质进展 → 输出当前结论 + 缺口，等用户决定
- 需要写权限 → 停，给动作/范围/影响/回滚
- 证据与假设冲突 → 修正假设并记录，不硬凑结论
- 取证会显著影响现网（大查询、日志洪峰）→ 停，先说明风险

---

## 10. 验收测试

| ID | 测试 | 通过标准 |
|---|---|---|
| V1 | 只读写失败 | MySQL/达梦/Redis/ES/K8s 的写操作全部失败 |
| V2 | 只读查询成功 | 各目标的典型诊断查询成功 |
| V3 | 落盘 | 执行 `echo hi` 后 `evidence.md` 有命令与输出；JSON 字段正确 |
| V4 | 断点续跑 | 新会话仅读账本即可复述当前假设、已排除项、下一步 |
| V5 | 换 agent | Cursor 规则生效；Codex 按降级模板能拦截写操作 |
| V6 | 脱敏 | 输出含 `password=xxx` / `token: xxx` 时，账本为 `***` |
| V7 | 轮转 | `evidence.md` 超过 5MB 自动切分，旧文件可查 |
| V8 | 权限护栏 | `rm -rf`、`kubectl delete`、`git push` 被拦或需确认 |
| V9 | K8s 最小权限 | `auth can-i get secrets` = no；`get pods` = yes |
| V10 | 连接/超时 | 第 6 个 DB 连接被拒；慢查询 30s 被中止；`kubectl logs` 有 tail 上限 |
| V11 | 压缩快照 | 触发压缩后存在 `compact-*.jsonl` |
| V12 | 离线安装 | 断网环境可完成安装、生成、自检 |

---

## 11. 里程碑

| 阶段 | 范围 | 退出标准 | 工期（v1 估算，`[假设]`） |
|---|---|---|---|
| M0 安全底座 | 修正落点；建 DB+Redis 只读身份；写失败测试；K8s RBAC 排除 secrets | V1/V2/V3/V9 通过 | 2h + 审批等待 |
| M1 账本闭环 | 4 文件模板；hook 截断/脱敏/轮转；接一个真实任务；授权台账 | V4/V6/V7/V10/V11 通过 | 半天 |
| M2 多 agent 与度量 | rulesync 生成；Cursor/Codex 兼容；指标汇总；离线包 | V5/V8/V12 通过；采集一次基线 | 半天 |

> 工期不含账号审批与网络开通；这两项通常是最长路径。

---

## 12. 风险台账

| 风险 | 概率 | 影响 | 对策 |
|---|---|---|---|
| 只读账号审批慢 | 高 | 阻塞 M0 | 先用现有从库/只读库；并行走审批 |
| hook 噪音/性能 | 中 | 账本不可读、拖慢会话 | 只记命令+摘要；异步写；8KB 截断 |
| Windows 兼容 | 中 | hook 不执行 | 显式 `shell: bash` 或 Node exec form |
| rulesync 上游变更 | 中 | 生成失败 | 版本钉扎；生成物纳入验收 |
| 凭证泄漏 | 中 | 安全事件 | 变量化、600 权限、90 天轮转、`git grep` 检查 |
| 诊断查询自伤 | 中 | 二次故障 | 连接数/超时/从库/日志 tail 服务端强制 |
| 模型绕过 deny | 高 | 误操作 | 安全边界放只读账号；deny 仅护栏 |
| 规则膨胀 | 中 | 上下文成本、执行率下降 | 分层 + 项目层 ≤30 行 + 每季度清理 |
| 账本含商户数据 | 中 | 合规风险 | 脱敏规则 + 保留期 + 访问范围 |

---

## 13. 开放问题（需要拍板）

| ID  | 问题             | 选项                                                   | 建议默认                          |
| --- | -------------- | ---------------------------------------------------- | ----------------------------- |
| Q1  | 基座仓放哪          | A. 独立 git repo；B. 本仓 `agent-md/` 子目录                 | A（可被多项目引用、可版本化）               |
| Q2  | 是否真的多 agent 并存 | A. 只 Claude Code；B. Claude Code + Cursor；C. 再加 Codex | B；Codex 只做降级模板，不承诺自动          |
| Q3  | 只读身份首版范围       | A. DB + Redis；B. 全部五类                                | A，跑通闭环后再扩                     |
| Q4  | 是否允许通用 `curl`  | A. 不允许；B. 仅 GET/HEAD 白名单                             | A                             |
| Q5  | 证据保留期          | 30 / 90 / 180 天                                      | 90 天，含商户数据的任务单独 30 天          |
| Q6  | Agent 运行位置     | A. Windows 主力机；B. Linux 跳板机                          | B 更稳（shell/权限/网络），Windows 做备用 |

---

## 附录 A：v1 勘误速查

| v1 位置 | 原文 | 处理 |
|---|---|---|
| §2 目录 | `settings/permissions.json`、`settings/hooks.json` | 改为 `.rulesync/` 源 + 生成 `settings.json` |
| §3.2 | `curl -s *` 白名单 | 删除 |
| §3.2 | `Bash(*DROP *)` 当硬边界 | 保留为护栏，但注明可绕过；边界放账号 |
| §3.3 | `$CLAUDE_TOOL_INPUT` / `$CLAUDE_TOOL_OUTPUT` | 改为 stdin JSON 解析 |
| §3.3 | PreCompact 只写一行 | 改为读 `transcript_path` |
| §4 | K8s ClusterRole 全资源 | 排除 secrets/exec/portforward |
| §4 | MySQL `SELECT ON *.*` | 改 schema 白名单 |
| §5A | `cp *.json ~/.claude/` | 改为 rulesync `--global` 生成/合并 |
| §5B | `ln -s` | 改为 `@AGENTS.md` import |
| §6 | `mcp.json` | 改为 `.mcp.json` |
| §8 | "基本不用重做" | 改为兼容矩阵，Codex 权限手写 |
| §11 | 6 万+/32K 等数字 | 删除或标 `[假设]`，引用前重核 |

---

## 附录 B：核对来源（2026-12-03）

| 主题 | 来源 | 证据态 |
|---|---|---|
| Claude Code 权限语法、deny 在 bypass 下生效 | https://code.claude.com/docs/en/permissions 、https://code.claude.com/docs/en/agent-sdk/permissions | `[文档]` |
| Hooks 输入为 stdin JSON、`$CLAUDE_PROJECT_DIR` | https://code.claude.com/docs/en/hooks | `[文档]` |
| settings.json 是 permissions/hooks 的运行时落点 | https://code.claude.com/docs/en/settings | `[文档]` |
| AGENTS.md 原生支持（≥2.1.277）、CLAUDE.md 优先 | https://code.claude.com/docs/en/memory 、https://code.claude.com/docs/en/glossary | `[文档]` |
| MCP 配置 `.mcp.json` / `~/.claude.json` | https://code.claude.com/docs/en/mcp | `[文档]` |
| rulesync 支持 Claude Code/Cursor hooks+permissions，Codex 不支持 permissions | https://rulesync.dyoshikawa.com/reference/supported-tools 、https://rulesync.dyoshikawa.com/guide/configuration | `[文档]` |
| 本机 Claude Code 2.1.335；`~/.claude/settings.json` 存在 | 本机 | `[实测]` |
| 本机无 `jq`；Node v22.14.0 可用 | 本机 | `[实测]` |
| Windows hook 默认 Git Bash、可显式 `shell: bash` / exec form | https://code.claude.com/docs/en/hooks | `[文档]` |

> 说明：`code.claude.com` 与 `docs.claude.com` 在本机网络策略下无法直接打开，以上条目经检索摘要核对；关键项（尤其 hook 字段名与 settings 落点）在 M0 落地时必须用一次真实 hook 运行复验。
