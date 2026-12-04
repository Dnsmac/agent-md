# 项目差异层（L1，≤30 行）

> 通用义务见下方 L1；读现网 → L2（新 chat + `AGENTS.incident` / `@agent-base-incident`）；多轮留痕 → L3（维护者 `task open`）。  
> 凭证只写变量名，禁止明文。

{{L1_CORE}}

## 环境（L2 现网只读时填）

- 集群 / 命名空间：
- 数据库：<库名>（`DIAG_MYSQL_USER` / `DIAG_MYSQL_PASSWORD`）
- Redis / ES：（变量名）
- 网络：跳板 / 代理

## 项目

- 模块 / 入口：
- 构建 / 单测：`mvn …` 或本仓命令
- 验证（L1 完成认这个）：`<一条可执行命令，退出码 0>`
- 已知坑 / 接口约定：
