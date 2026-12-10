-- Nenhuma concessão automática de parceria.
-- A lista de papéis aprovados está vazia. Repetir este arquivo não acrescenta direito.

SET @perm_table = (
    SELECT TABLE_NAME
    FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE()
      AND LOWER(TABLE_NAME) IN ('uservenuepermission', 'userpermission')
    ORDER BY CASE WHEN LOWER(TABLE_NAME) = 'uservenuepermission' THEN 0 ELSE 1 END
    LIMIT 1
);

SET @sql = IF(
    @perm_table IS NULL,
    'SELECT 1',
    CONCAT('UPDATE `', @perm_table, '` SET `permissions` = `permissions` WHERE 1 = 0')
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
