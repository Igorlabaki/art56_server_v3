CREATE TABLE `McpPolicyState` (
  `stateKey` VARCHAR(191) NOT NULL,
  `payload` TEXT NOT NULL,
  `expiresAt` BIGINT NULL,
  INDEX `McpPolicyState_expiresAt_idx` (`expiresAt`),
  PRIMARY KEY (`stateKey`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
