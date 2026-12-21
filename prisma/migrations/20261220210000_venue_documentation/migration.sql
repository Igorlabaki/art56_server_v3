-- AlterTable
ALTER TABLE `service_artwork` ADD COLUMN `uploadContext` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `task_change` ADD COLUMN `fileId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `venue_document_folder` (
    `id` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `parentId` VARCHAR(191) NULL,
    `parentKey` VARCHAR(191) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `nameKey` VARCHAR(120) NOT NULL,
    `activeSlot` INTEGER NULL DEFAULT 1,
    `revision` INTEGER NOT NULL DEFAULT 0,
    `restricted` BOOLEAN NOT NULL DEFAULT false,
    `memberIds` JSON NOT NULL,
    `createdBy` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `deletedAt` DATETIME(3) NULL,
    `trashId` VARCHAR(191) NULL,

    INDEX `venue_document_folder_venueId_parentId_activeSlot_idx`(`venueId`, `parentId`, `activeSlot`),
    INDEX `venue_document_folder_venueId_trashId_idx`(`venueId`, `trashId`),
    UNIQUE INDEX `documentation_folder_name`(`venueId`, `parentKey`, `nameKey`, `activeSlot`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `venue_document_asset` (
    `id` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(32) NOT NULL,
    `sourceId` VARCHAR(191) NOT NULL,
    `sourceVersion` VARCHAR(64) NOT NULL,
    `contextId` VARCHAR(191) NULL,
    `objectKey` VARCHAR(191) NULL,
    `mime` VARCHAR(191) NULL,
    `size` INTEGER NULL,
    `details` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `venue_document_asset_objectKey_key`(`objectKey`),
    INDEX `venue_document_asset_kind_sourceId_idx`(`kind`, `sourceId`),
    UNIQUE INDEX `documentation_asset_source`(`venueId`, `kind`, `sourceId`, `sourceVersion`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `venue_document_item` (
    `id` VARCHAR(191) NOT NULL,
    `venueId` VARCHAR(191) NOT NULL,
    `folderId` VARCHAR(191) NULL,
    `folderKey` VARCHAR(191) NOT NULL,
    `assetId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(180) NOT NULL,
    `nameKey` VARCHAR(180) NOT NULL,
    `activeSlot` INTEGER NULL DEFAULT 1,
    `revision` INTEGER NOT NULL DEFAULT 0,
    `createdBy` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `deletedAt` DATETIME(3) NULL,
    `trashId` VARCHAR(191) NULL,

    INDEX `documentation_item_search`(`venueId`, `activeSlot`, `nameKey`, `id`),
    INDEX `venue_document_item_venueId_trashId_idx`(`venueId`, `trashId`),
    INDEX `venue_document_item_assetId_activeSlot_idx`(`assetId`, `activeSlot`),
    UNIQUE INDEX `documentation_item_asset`(`venueId`, `folderKey`, `assetId`, `activeSlot`),
    UNIQUE INDEX `documentation_item_name`(`venueId`, `folderKey`, `nameKey`, `activeSlot`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `venue_document_operation` (
    `venueId` VARCHAR(191) NOT NULL,
    `actorId` VARCHAR(191) NOT NULL,
    `id` VARCHAR(64) NOT NULL,
    `fingerprint` CHAR(64) NOT NULL,
    `result` JSON NULL,
    `objectKey` VARCHAR(191) NULL,
    `cancelledAt` DATETIME(3) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `venue_document_operation_updatedAt_idx`(`updatedAt`),
    PRIMARY KEY (`venueId`, `actorId`, `id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

