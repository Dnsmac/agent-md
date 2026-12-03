-- 达梦只读诊断账号模板
-- 注意：不同 DM 版本的 PROFILE / 超时参数名可能不同，执行前按版本核对（[假设]）。

CREATE USER DIAG IDENTIFIED BY "<PASSWORD>";
GRANT SELECT ON "<SCHEMA>"."*" TO DIAG;
-- 如版本要求 schema 级授权，改为逐表/逐视图授予 SELECT
-- 会话数限制：通过 PROFILE 或实例参数限制（按版本核对）
-- 语句超时：通过 PROFILE / MAX_EXEC_TIME 类参数限制（按版本核对）

-- 验收：SELECT 成功；INSERT/UPDATE/DELETE/DDL 被拒；会话数达上限后新连接被拒。
