-- Tests wipe this database, so its name must end with _test.
CREATE DATABASE IF NOT EXISTS account_hub_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
GRANT ALL PRIVILEGES ON account_hub_test.* TO 'hub'@'%';
