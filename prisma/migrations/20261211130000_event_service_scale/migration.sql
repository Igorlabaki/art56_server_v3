-- Aditivo. Não altera proposal, proposalService nem dataEvent.
-- Sem chave estrangeira e sem cascata física (relationMode = prisma).
-- A identidade do ciclo é activeKey + cycle, não o id da linha comercial.

-- CreateTable
CREATE TABLE `event_service_scale` (
    `id` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `proposalId` VARCHAR(191) NOT NULL,
    `serviceId` VARCHAR(191) NOT NULL,
    `dateEventId` VARCHAR(191) NOT NULL,
    `cycle` INTEGER NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 0,
    `activeKey` VARCHAR(191) NULL,
    `confirmedAt` DATETIME(3) NULL,
    `confirmedByUserId` VARCHAR(191) NULL,
    `endedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `event_service_scale_activeKey_key`(`activeKey`),
    UNIQUE INDEX `event_service_scale_proposalId_serviceId_dateEventId_cycle_key`(`proposalId`, `serviceId`, `dateEventId`, `cycle`),
    INDEX `event_service_scale_proposalId_idx`(`proposalId`),
    INDEX `event_service_scale_venueId_idx`(`venueId`),
    INDEX `event_service_scale_serviceId_idx`(`serviceId`),
    INDEX `event_service_scale_dateEventId_idx`(`dateEventId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `event_service_scale_contact` (
    `id` VARCHAR(191) NOT NULL,
    `scaleId` VARCHAR(191) NOT NULL,
    `contactId` VARCHAR(191) NOT NULL,
    `position` INTEGER NOT NULL DEFAULT 0,

    UNIQUE INDEX `event_service_scale_contact_scaleId_contactId_key`(`scaleId`, `contactId`),
    INDEX `event_service_scale_contact_contactId_idx`(`contactId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
