-- AlterTable
ALTER TABLE `partnership` ADD COLUMN `sellerAccountId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `seller_account` (
    `id` VARCHAR(191) NOT NULL,
    `googleSubject` VARBINARY(255) NOT NULL,
    `email` VARCHAR(254) NOT NULL,
    `displayName` VARCHAR(120) NULL,
    `suspendedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `seller_account_googleSubject_key`(`googleSubject`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `seller_account_session` (
    `id` VARCHAR(191) NOT NULL,
    `sellerAccountId` VARCHAR(191) NOT NULL,
    `digest` BINARY(32) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `revokedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `seller_account_session_digest_key`(`digest`),
    INDEX `seller_account_session_sellerAccountId_revokedAt_idx`(`sellerAccountId`, `revokedAt`),
    INDEX `seller_account_session_expiresAt_idx`(`expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `seller_discovery_profile` (
    `sellerAccountId` VARCHAR(191) NOT NULL,
    `discoverable` BOOLEAN NOT NULL DEFAULT false,
    `shareMetrics` BOOLEAN NOT NULL DEFAULT false,
    `city` VARCHAR(120) NULL,
    `state` CHAR(2) NULL,
    `eventTypes` VARCHAR(240) NULL,
    `version` INTEGER NOT NULL DEFAULT 0,
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `seller_discovery_profile_discoverable_state_city_sellerAccou_idx`(`discoverable`, `state`, `city`, `sellerAccountId`),
    PRIMARY KEY (`sellerAccountId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `venue_seller_recruitment` (
    `venueId` VARCHAR(191) NOT NULL,
    `acceptingApplications` BOOLEAN NOT NULL DEFAULT false,
    `shareMetrics` BOOLEAN NOT NULL DEFAULT false,
    `shareSellerMetrics` BOOLEAN NOT NULL DEFAULT false,
    `eventTypes` VARCHAR(240) NULL,
    `rentalRange` VARCHAR(120) NULL,
    `version` INTEGER NOT NULL DEFAULT 0,
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `venue_seller_recruitment_acceptingApplications_venueId_idx`(`acceptingApplications`, `venueId`),
    PRIMARY KEY (`venueId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `seller_application` (
    `id` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `sellerAccountId` VARCHAR(191) NOT NULL,
    `status` ENUM('PENDING_RESPONSE', 'COUNTERED', 'ACCEPTED', 'DECLINED', 'WITHDRAWN') NOT NULL,
    `initiatorKind` ENUM('SELLER', 'VENUE') NOT NULL,
    `awaitingActorKind` ENUM('SELLER', 'VENUE') NULL,
    `version` INTEGER NOT NULL,
    `currentRevision` INTEGER NOT NULL,
    `openKey` BINARY(32) NULL,
    `linkedPartnershipId` VARCHAR(191) NULL,
    `acceptedRevision` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `closedAt` DATETIME(3) NULL,

    UNIQUE INDEX `seller_application_openKey_key`(`openKey`),
    INDEX `seller_application_venueId_updatedAt_id_idx`(`venueId`, `updatedAt`, `id`),
    INDEX `seller_application_sellerAccountId_updatedAt_id_idx`(`sellerAccountId`, `updatedAt`, `id`),
    INDEX `seller_application_linkedPartnershipId_idx`(`linkedPartnershipId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `seller_application_offer` (
    `applicationId` VARCHAR(191) NOT NULL,
    `revision` INTEGER NOT NULL,
    `rateBps` INTEGER NOT NULL,
    `basisPolicy` VARCHAR(32) NOT NULL,
    `actorKind` ENUM('SELLER', 'VENUE') NOT NULL,
    `actorId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `reactivationPartnershipId` VARCHAR(191) NULL,
    `reactivationVersion` INTEGER NULL,

    PRIMARY KEY (`applicationId`, `revision`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `seller_application_event` (
    `id` VARCHAR(191) NOT NULL,
    `applicationId` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `version` INTEGER NOT NULL,
    `kind` VARCHAR(32) NOT NULL,
    `actorKind` ENUM('SELLER', 'VENUE') NOT NULL,
    `actorId` VARCHAR(191) NOT NULL,
    `offerRevision` INTEGER NOT NULL,
    `operationScope` VARCHAR(191) NOT NULL,
    `keyHash` BINARY(32) NOT NULL,
    `requestHash` BINARY(32) NOT NULL,
    `result` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `seller_application_event_venueId_createdAt_id_idx`(`venueId`, `createdAt`, `id`),
    UNIQUE INDEX `seller_application_event_applicationId_version_key`(`applicationId`, `version`),
    UNIQUE INDEX `seller_application_event_operationScope_keyHash_key`(`operationScope`, `keyHash`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `seller_application_notice` (
    `id` VARCHAR(191) NOT NULL,
    `eventId` VARCHAR(191) NOT NULL,
    `applicationId` VARCHAR(191) NOT NULL,
    `audience` ENUM('SELLER', 'VENUE') NOT NULL,
    `venueId` VARCHAR(191) NULL,
    `sellerAccountId` VARCHAR(191) NULL,
    `kind` VARCHAR(32) NOT NULL,
    `sellerReadAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `seller_application_notice_venueId_createdAt_id_idx`(`venueId`, `createdAt`, `id`),
    INDEX `seller_application_notice_sellerAccountId_createdAt_id_idx`(`sellerAccountId`, `createdAt`, `id`),
    UNIQUE INDEX `seller_application_notice_eventId_audience_key`(`eventId`, `audience`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `seller_application_notice_read` (
    `noticeId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `readAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `seller_application_notice_read_userId_readAt_idx`(`userId`, `readAt`),
    PRIMARY KEY (`noticeId`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `seller_discovery_event` (
    `actorKind` ENUM('SELLER', 'VENUE') NOT NULL,
    `profileId` VARCHAR(191) NOT NULL,
    `version` INTEGER NOT NULL,
    `actorId` VARCHAR(191) NOT NULL,
    `published` BOOLEAN NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`actorKind`, `profileId`, `version`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `proposal_venueId_createdAt_approved_idx` ON `proposal`(`venueId`, `createdAt`, `approved`);

CREATE TABLE `seller_market_rate` (
    `key` BINARY(32) NOT NULL,
    `bucket` DATETIME(3) NOT NULL,
    `hits` INTEGER NOT NULL,
    INDEX `seller_market_rate_bucket_idx`(`bucket`),
    PRIMARY KEY (`key`, `bucket`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `partnership_sellerAccountId_enabled_venueId_idx` ON `partnership`(`sellerAccountId`, `enabled`, `venueId`);

-- CreateIndex
CREATE INDEX `partnership_sellerGoogleId_idx` ON `partnership`(`sellerGoogleId`);

-- CreateIndex
CREATE INDEX `partnership_sellerEmail_sellerManaged_idx` ON `partnership`(`sellerEmail`, `sellerManaged`);

-- CreateIndex
CREATE UNIQUE INDEX `partnership_venueId_sellerAccountId_key` ON `partnership`(`venueId`, `sellerAccountId`);

