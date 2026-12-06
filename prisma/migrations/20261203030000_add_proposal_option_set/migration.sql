CREATE TABLE `proposal_option_set` (
    `proposalId` VARCHAR(191) NOT NULL,
    `draftRevision` INTEGER NOT NULL DEFAULT 0,
    `draft` JSON NOT NULL,
    `publishedRevision` INTEGER NOT NULL DEFAULT 0,
    `published` JSON NULL,
    `minAmount` DOUBLE NULL,
    `maxAmount` DOUBLE NULL,
    `choiceDigest` CHAR(64) NULL,
    `selectedOptionId` VARCHAR(191) NULL,
    `selectedAt` DATETIME(3) NULL,
    PRIMARY KEY (`proposalId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `proposal_option_acceptance` (
    `proposalId` VARCHAR(191) NOT NULL,
    `revision` INTEGER NOT NULL,
    `optionId` VARCHAR(191) NOT NULL,
    `snapshot` JSON NOT NULL,
    `acceptedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (`proposalId`, `revision`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
