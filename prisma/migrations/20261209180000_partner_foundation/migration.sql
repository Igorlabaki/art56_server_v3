-- Aditivo. Não altera proposal, payment, expense, proposal_cost, contact nem fin_*.
-- Sem chave estrangeira e sem cascata (relationMode = prisma).
-- Sem backfill comercial. Pedidos antigos não ganham parceiro.

-- CreateTable
CREATE TABLE `partnership` (
    `id` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `contactId` VARCHAR(191) NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `rateBps` INTEGER NULL,
    `publicCode` VARCHAR(64) NOT NULL,
    `publicDigest` BINARY(32) NOT NULL,
    `secretHash` BINARY(32) NULL,
    `accessVersion` INTEGER NOT NULL DEFAULT 0,
    `version` INTEGER NOT NULL DEFAULT 0,
    `revokedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `partnership_contactId_key`(`contactId`),
    UNIQUE INDEX `partnership_publicDigest_key`(`publicDigest`),
    UNIQUE INDEX `partnership_secretHash_key`(`secretHash`),
    UNIQUE INDEX `partnership_venueId_contactId_key`(`venueId`, `contactId`),
    INDEX `partnership_venueId_enabled_idx`(`venueId`, `enabled`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `portal_session` (
    `id` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `partnershipId` VARCHAR(191) NOT NULL,
    `digest` BINARY(32) NOT NULL,
    `version` INTEGER NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `revokedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `portal_session_digest_key`(`digest`),
    INDEX `portal_session_venueId_idx`(`venueId`),
    INDEX `portal_session_partnershipId_version_idx`(`partnershipId`, `version`),
    INDEX `portal_session_expiresAt_idx`(`expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `partner_submission` (
    `id` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `keyHash` BINARY(32) NOT NULL,
    `requestHash` BINARY(32) NOT NULL,
    `proposalId` VARCHAR(191) NOT NULL,
    `outcome` ENUM('CREATED', 'REPLAY', 'CONFLICT', 'REJECTED') NOT NULL,
    `response` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `partner_submission_proposalId_key`(`proposalId`),
    UNIQUE INDEX `partner_submission_venueId_keyHash_key`(`venueId`, `keyHash`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `referral` (
    `id` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `partnershipId` VARCHAR(191) NOT NULL,
    `proposalId` VARCHAR(191) NOT NULL,
    `rateBps` INTEGER NOT NULL,
    `rateVersion` INTEGER NOT NULL,
    `partnerLabel` VARCHAR(120) NOT NULL,
    `attributedAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `referral_proposalId_key`(`proposalId`),
    INDEX `referral_partnershipId_idx`(`partnershipId`),
    INDEX `referral_venueId_partnershipId_attributedAt_id_idx`(`venueId`, `partnershipId`, `attributedAt`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `partner_commission` (
    `id` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `referralId` VARCHAR(191) NOT NULL,
    `cycle` INTEGER NOT NULL,
    `basisCents` BIGINT NOT NULL,
    `rateBps` INTEGER NOT NULL,
    `dueCents` BIGINT NOT NULL,
    `status` ENUM('DUE', 'ZERO', 'PAID', 'VOID', 'REVIEW') NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 0,
    `closedAt` DATETIME(3) NOT NULL,
    `endedAt` DATETIME(3) NULL,
    `activeKey` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `partner_commission_activeKey_key`(`activeKey`),
    UNIQUE INDEX `partner_commission_referralId_cycle_key`(`referralId`, `cycle`),
    INDEX `partner_commission_venueId_status_closedAt_idx`(`venueId`, `status`, `closedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `partner_movement` (
    `id` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `commissionId` VARCHAR(191) NOT NULL,
    `kind` ENUM('PAY', 'REVERSE') NOT NULL,
    `amountCents` BIGINT NOT NULL,
    `effectiveDate` CHAR(10) NOT NULL,
    `actorId` VARCHAR(191) NOT NULL,
    `note` VARCHAR(280) NULL,
    `method` VARCHAR(40) NULL,
    `reversesId` VARCHAR(191) NULL,
    `keyHash` BINARY(32) NOT NULL,
    `requestHash` BINARY(32) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `partner_movement_reversesId_key`(`reversesId`),
    UNIQUE INDEX `partner_movement_venueId_keyHash_key`(`venueId`, `keyHash`),
    INDEX `partner_movement_commissionId_idx`(`commissionId`),
    INDEX `partner_movement_venueId_commissionId_createdAt_id_idx`(`venueId`, `commissionId`, `createdAt`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `partner_audit` (
    `id` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `partnershipId` VARCHAR(191) NOT NULL,
    `commissionId` VARCHAR(191) NULL,
    `action` VARCHAR(64) NOT NULL,
    `actorId` VARCHAR(191) NULL,
    `systemOrigin` BOOLEAN NOT NULL DEFAULT false,
    `before` JSON NULL,
    `after` JSON NULL,
    `reason` VARCHAR(280) NULL,
    `requestId` VARCHAR(64) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `partner_audit_partnershipId_idx`(`partnershipId`),
    INDEX `partner_audit_commissionId_idx`(`commissionId`),
    INDEX `partner_audit_venueId_partnershipId_createdAt_idx`(`venueId`, `partnershipId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
