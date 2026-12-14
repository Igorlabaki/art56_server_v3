-- Additive: nullable Google subject and a session table beside portal_session.
-- Multiple null sellerGoogleId values stay valid. No backfill.

ALTER TABLE `partnership`
    ADD COLUMN `sellerGoogleId` VARCHAR(255) NULL;

CREATE UNIQUE INDEX `partnership_venueId_sellerGoogleId_key` ON `partnership`(`venueId`, `sellerGoogleId`);

CREATE TABLE `seller_session` (
    `id` VARCHAR(191) NOT NULL,
    `kind` ENUM('PANEL', 'SELECTION') NOT NULL,
    `venueId` VARCHAR(191) NULL,
    `partnershipId` VARCHAR(191) NULL,
    `digest` BINARY(32) NOT NULL,
    `allowedIds` TEXT NULL,
    `googleSub` VARCHAR(255) NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `revokedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `seller_session_digest_key`(`digest`),
    INDEX `seller_session_venueId_idx`(`venueId`),
    INDEX `seller_session_partnershipId_idx`(`partnershipId`),
    INDEX `seller_session_expiresAt_idx`(`expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
