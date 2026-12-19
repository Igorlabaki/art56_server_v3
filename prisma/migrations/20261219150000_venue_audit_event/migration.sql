CREATE TABLE `venue_audit_event` (
  `id` VARCHAR(191) NOT NULL,
  `venueId` VARCHAR(191) NOT NULL,
  `occurredAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `category` VARCHAR(40) NOT NULL,
  `action` VARCHAR(80) NOT NULL,
  `actorId` VARCHAR(191) NULL,
  `origin` VARCHAR(24) NOT NULL,
  `result` VARCHAR(24) NOT NULL,
  `resourceType` VARCHAR(40) NOT NULL,
  `resourceId` VARCHAR(191) NOT NULL,
  `changes` JSON NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `venue_audit_timeline` (`venueId`, `occurredAt`, `id`),
  INDEX `venue_audit_resource` (`venueId`, `resourceId`, `occurredAt`, `id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
