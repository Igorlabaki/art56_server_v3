-- CreateTable
CREATE TABLE `venue_task` (
    `id` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `title` VARCHAR(160) NOT NULL,
    `description` TEXT NULL,
    `category` VARCHAR(191) NULL,
    `priority` INTEGER NOT NULL DEFAULT 2,
    `assigneeId` VARCHAR(191) NULL,
    `eventId` VARCHAR(191) NULL,
    `due` CHAR(10) NULL,
    `estimate` INTEGER NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'PENDING',
    `cost` VARCHAR(191) NOT NULL DEFAULT 'UNKNOWN',
    `createdBy` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `completedAt` DATETIME(3) NULL,
    `completedBy` VARCHAR(191) NULL,
    `archived` BOOLEAN NOT NULL DEFAULT false,
    `version` INTEGER NOT NULL DEFAULT 0,

    INDEX `venue_task_venueId_archived_status_due_idx`(`venueId`, `archived`, `status`, `due`),
    INDEX `venue_task_venueId_assigneeId_idx`(`venueId`, `assigneeId`),
    INDEX `venue_task_venueId_eventId_idx`(`venueId`, `eventId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `task_expense` (
    `expenseId` VARCHAR(191) NOT NULL,
    `taskId` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `actor` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `task_expense_taskId_idx`(`taskId`),
    INDEX `task_expense_venueId_idx`(`venueId`),
    PRIMARY KEY (`expenseId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `task_change` (
    `id` VARCHAR(191) NOT NULL,
    `taskId` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `actor` VARCHAR(191) NOT NULL,
    `label` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `operation` VARCHAR(64) NULL,
    `digest` CHAR(64) NULL,

    INDEX `task_change_taskId_createdAt_idx`(`taskId`, `createdAt`),
    UNIQUE INDEX `task_change_venueId_operation_key`(`venueId`, `operation`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `task_file` (
    `id` VARCHAR(191) NOT NULL,
    `taskId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `mime` VARCHAR(191) NOT NULL,
    `bytes` MEDIUMBLOB NOT NULL,
    `receiptExpenseId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `task_file_taskId_idx`(`taskId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
