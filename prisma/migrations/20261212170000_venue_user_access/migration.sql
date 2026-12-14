ALTER TABLE `userVenuePermission` ADD COLUMN `accessRevision` INTEGER NOT NULL DEFAULT 0;

CREATE TABLE `venueAccessAudit` (
    `id` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `organizationId` VARCHAR(191) NOT NULL,
    `actorUserId` VARCHAR(191) NOT NULL,
    `targetUserId` VARCHAR(191) NOT NULL,
    `action` VARCHAR(16) NOT NULL,
    `before` TEXT NULL,
    `after` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `venueAccessAudit_venueId_createdAt_idx`(`venueId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
