-- CreateTable
CREATE TABLE `venue_review_settings` (
    `venueId` VARCHAR(191) NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `revision` INTEGER NOT NULL DEFAULT 1,
    `currentVersionId` VARCHAR(191) NULL,
    `updatedBy` VARCHAR(191) NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`venueId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `review_template_version` (
    `id` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `questions` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `review_template_version_venueId_createdAt_idx`(`venueId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `proposal_review` (
    `proposalId` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `activeInviteId` VARCHAR(191) NULL,
    `validSubmissionId` VARCHAR(191) NULL,

    INDEX `proposal_review_venueId_validSubmissionId_idx`(`venueId`, `validSubmissionId`),
    PRIMARY KEY (`proposalId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `review_invite` (
    `id` VARCHAR(191) NOT NULL,
    `proposalId` VARCHAR(191) NOT NULL,
    `versionId` VARCHAR(191) NOT NULL,
    `tokenDigest` CHAR(64) NOT NULL,
    `tokenCiphertext` TEXT NULL,
    `status` ENUM('PREPARED', 'REVOKED', 'ANSWERED') NOT NULL DEFAULT 'PREPARED',
    `periodRevision` VARCHAR(191) NOT NULL,
    `recipientRevision` VARCHAR(191) NOT NULL,
    `recipientName` VARCHAR(191) NOT NULL,
    `spaceName` VARCHAR(191) NOT NULL,
    `eventLabel` VARCHAR(191) NOT NULL,
    `startDay` CHAR(10) NOT NULL,
    `endDay` CHAR(10) NOT NULL,
    `preparedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `preparedBy` VARCHAR(191) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `revokedAt` DATETIME(3) NULL,
    `revokedReason` VARCHAR(191) NULL,

    UNIQUE INDEX `review_invite_tokenDigest_key`(`tokenDigest`),
    INDEX `review_invite_proposalId_preparedAt_id_idx`(`proposalId`, `preparedAt`, `id`),
    INDEX `review_invite_versionId_idx`(`versionId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `review_submission` (
    `id` VARCHAR(191) NOT NULL,
    `inviteId` VARCHAR(191) NOT NULL,
    `submittedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `invalidatedAt` DATETIME(3) NULL,
    `invalidatedBy` VARCHAR(191) NULL,
    `invalidationReason` TEXT NULL,

    UNIQUE INDEX `review_submission_inviteId_key`(`inviteId`),
    INDEX `review_submission_submittedAt_id_idx`(`submittedAt`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `review_answer` (
    `submissionId` VARCHAR(191) NOT NULL,
    `questionRevisionId` VARCHAR(191) NOT NULL,
    `ratingValue` INTEGER NULL,
    `binaryValue` BOOLEAN NULL,
    `textValue` TEXT NULL,

    INDEX `review_answer_questionRevisionId_submissionId_idx`(`questionRevisionId`, `submissionId`),
    PRIMARY KEY (`submissionId`, `questionRevisionId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `event_review_audit` (
    `id` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `proposalId` VARCHAR(191) NULL,
    `actorId` VARCHAR(191) NULL,
    `action` VARCHAR(191) NOT NULL,
    `resourceId` VARCHAR(191) NULL,
    `detail` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `event_review_audit_venueId_createdAt_idx`(`venueId`, `createdAt`),
    INDEX `event_review_audit_proposalId_idx`(`proposalId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
