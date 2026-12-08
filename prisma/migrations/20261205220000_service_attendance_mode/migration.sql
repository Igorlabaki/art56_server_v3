ALTER TABLE `proposalService` ADD COLUMN `manualAttendance` BOOLEAN NULL;
ALTER TABLE `service` ADD COLUMN `archivedAt` DATETIME(3) NULL;
ALTER TABLE `proposalService` ADD COLUMN `addOns` JSON NULL;
ALTER TABLE `proposalService` ADD COLUMN `gallery` JSON NULL;
ALTER TABLE `proposalService` ADD COLUMN `serviceName` VARCHAR(191) NULL;
ALTER TABLE `service` ADD COLUMN `gallery` JSON NULL;
CREATE TABLE `service_artwork` (
  `id` VARCHAR(191) NOT NULL,
  `venueId` VARCHAR(191) NOT NULL,
  `objectKey` VARCHAR(191) NOT NULL,
  `mimeType` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `linkedAt` DATETIME(3) NULL,
  `deletingAt` DATETIME(3) NULL,
  UNIQUE INDEX `service_artwork_objectKey_key`(`objectKey`),
  INDEX `service_artwork_venueId_idx`(`venueId`),
  INDEX `service_artwork_linkedAt_createdAt_idx`(`linkedAt`, `createdAt`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
