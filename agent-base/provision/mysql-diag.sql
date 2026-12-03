-- MySQL 只读诊断账号（把 <...> 换成环境值后手工执行）
-- 原则：schema 白名单 + 连接数上限 + 语句超时；不授 FILE / 写权限。
-- 先确认版本：5.7+ 支持 max_execution_time；MariaDB 用 max_statement_time。

CREATE USER 'diag'@'<CIDR>' IDENTIFIED BY '<PASSWORD>';
GRANT SELECT ON `<SCHEMA>`.* TO 'diag'@'<CIDR>';
-- 只读运维视图；如不需要 PROCESSLIST / 主从状态可删掉这两行
GRANT PROCESS ON *.* TO 'diag'@'<CIDR>';
GRANT REPLICATION CLIENT ON *.* TO 'diag'@'<CIDR>';
ALTER USER 'diag'@'<CIDR>' WITH MAX_USER_CONNECTIONS 5;

-- 全局默认（按需改为会话级；不要影响应用账号）
SET GLOBAL max_execution_time = 30000;

-- 验收（必须全部符合）
-- 1) SELECT 1 成功
-- 2) CREATE TEMPORARY TABLE / INSERT / UPDATE / DELETE / DDL 全部被拒
-- 3) SELECT user, authentication_string FROM mysql.user 被拒
-- 4) 第 6 个连接被拒
