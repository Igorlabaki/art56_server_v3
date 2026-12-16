ALTER TABLE `referral` ADD COLUMN `sellerIncentives` BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE `partner_commission`
    ADD COLUMN `rateOrigin` VARCHAR(16) NULL,
    ADD COLUMN `rentalCategoryId` VARCHAR(191) NULL,
    ADD COLUMN `incentiveVersionId` VARCHAR(191) NULL,
    ADD COLUMN `incentiveAcceptanceId` VARCHAR(191) NULL;

CREATE TABLE `seller_category_rate` (
    `partnershipId` VARCHAR(191) NOT NULL,
    `rentalCategoryId` VARCHAR(191) NOT NULL,
    `rateBps` INTEGER NOT NULL,
    PRIMARY KEY (`partnershipId`, `rentalCategoryId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `seller_incentive_version` (
    `id` VARCHAR(191) NOT NULL,
    `offerId` VARCHAR(191) NOT NULL,
    `revision` INTEGER NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `rentalCategoryId` VARCHAR(191) NOT NULL,
    `partnershipId` VARCHAR(191) NULL,
    `name` VARCHAR(120) NOT NULL,
    `rateBps` INTEGER NOT NULL,
    `eventFrom` CHAR(10) NULL,
    `eventThrough` CHAR(10) NULL,
    `weekdays` VARCHAR(13) NOT NULL,
    `confirmThrough` CHAR(10) NULL,
    `publishedAt` DATETIME(3) NOT NULL,
    `retiredAt` DATETIME(3) NULL,
    UNIQUE INDEX `seller_incentive_version_offerId_revision_key`(`offerId`, `revision`),
    INDEX `seller_incentive_version_venueId_retiredAt_idx`(`venueId`, `retiredAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `seller_incentive_acceptance` (
    `id` VARCHAR(191) NOT NULL,
    `partnershipId` VARCHAR(191) NOT NULL,
    `versionId` VARCHAR(191) NOT NULL,
    `acceptedAt` DATETIME(3) NOT NULL,
    UNIQUE INDEX `seller_incentive_acceptance_partnershipId_versionId_key`(`partnershipId`, `versionId`),
    INDEX `seller_incentive_acceptance_versionId_idx`(`versionId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
