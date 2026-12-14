-- Additive seller mailbox. No foreign keys (relationMode = prisma). No backfill.

CREATE TABLE `seller_notice` (
    `id` VARCHAR(191) NOT NULL,
    `partnershipId` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `kind` ENUM('REFERRAL', 'COMMISSION_DUE', 'COMMISSION_PAID', 'COMMISSION_REVIEW', 'ACCESS_DISABLED') NOT NULL,
    `sourceKey` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `readAt` DATETIME(3) NULL,

    UNIQUE INDEX `seller_notice_partnershipId_sourceKey_key`(`partnershipId`, `sourceKey`),
    INDEX `seller_notice_venueId_idx`(`venueId`),
    INDEX `seller_notice_partnershipId_createdAt_idx`(`partnershipId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
