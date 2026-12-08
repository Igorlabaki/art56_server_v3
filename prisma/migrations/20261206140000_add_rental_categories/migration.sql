ALTER TABLE `venue`
    ADD COLUMN `legacyRentalCategoryId` VARCHAR(191) NULL,
    ADD COLUMN `rentalCategoriesPublicEnabled` BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE `venue_rental_category` (
    `id` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `proposalType` ENUM('EVENT', 'OVERNIGHT', 'PRODUCTION', 'BARTER', 'OTHER') NOT NULL,
    `unit` ENUM('PER_PERSON', 'PER_HOUR', 'PER_DAY', 'PER_PERSON_DAY', 'PER_PERSON_HOUR', 'TIERED') NOT NULL,
    `stay` BOOLEAN NOT NULL DEFAULT false,
    `rateCents` INTEGER NOT NULL,
    `minimumCents` INTEGER NULL,
    `minimumMinutes` INTEGER NULL,
    `weekdays` VARCHAR(13) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `initialKey` VARCHAR(191) NULL,
    `archivedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    UNIQUE INDEX `venue_rental_category_initialKey_key`(`initialKey`),
    UNIQUE INDEX `venue_rental_category_venueId_name_key`(`venueId`, `name`),
    INDEX `venue_rental_category_venueId_archivedAt_idx`(`venueId`, `archivedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `SeasonalFee`
    ADD COLUMN `rentalCategoryId` VARCHAR(191) NULL,
    ADD INDEX `SeasonalFee_venueId_rentalCategoryId_idx`(`venueId`, `rentalCategoryId`);

ALTER TABLE `minimum_price_period`
    ADD COLUMN `rentalCategoryId` VARCHAR(191) NULL,
    ADD INDEX `minimum_price_period_venueId_rentalCategoryId_idx`(`venueId`, `rentalCategoryId`);

ALTER TABLE `proposal`
    ADD COLUMN `rentalCategoryId` VARCHAR(191) NULL,
    ADD COLUMN `rentalPricing` JSON NULL,
    ADD INDEX `proposal_rentalCategoryId_idx`(`rentalCategoryId`);
