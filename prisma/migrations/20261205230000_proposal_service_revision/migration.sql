CREATE TABLE `proposal_service_revision` (
  `id` VARCHAR(191) NOT NULL,
  `proposalId` VARCHAR(191) NOT NULL,
  `baseUpdatedAt` DATETIME(3) NOT NULL,
  `previous` JSON NOT NULL,
  `next` JSON NOT NULL,
  `createdBy` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `acceptedAt` DATETIME(3) NULL,
  INDEX `proposal_service_revision_proposalId_baseUpdatedAt_idx`(`proposalId`, `baseUpdatedAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
