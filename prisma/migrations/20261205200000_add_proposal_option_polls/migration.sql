CREATE TABLE `proposal_option_poll` (
    `id` VARCHAR(191) NOT NULL,
    `proposalId` VARCHAR(191) NOT NULL,
    `revision` INTEGER NOT NULL,
    `activeKey` VARCHAR(191) NULL,
    `question` VARCHAR(160) NOT NULL,
    `showPrices` BOOLEAN NOT NULL,
    `options` JSON NOT NULL,
    `deadline` DATETIME(3) NULL,
    `closedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `proposal_option_poll_activeKey_key`(`activeKey`),
    INDEX `proposal_option_poll_proposalId_revision_createdAt_idx`(`proposalId`, `revision`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `proposal_option_poll_vote` (
    `pollId` VARCHAR(191) NOT NULL,
    `voterKey` CHAR(64) NOT NULL,
    `optionId` VARCHAR(191) NOT NULL,
    INDEX `proposal_option_poll_vote_pollId_optionId_idx`(`pollId`, `optionId`),
    PRIMARY KEY (`pollId`, `voterKey`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
