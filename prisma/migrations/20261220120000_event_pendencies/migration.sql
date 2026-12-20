CREATE TABLE `venue_event_pendencies_settings` (
    `venueId` VARCHAR(191) NOT NULL,
    `leadDays` BIGINT NOT NULL DEFAULT 7,
    `warnGuests` BOOLEAN NOT NULL DEFAULT true,
    `warnWorkers` BOOLEAN NOT NULL DEFAULT true,
    `warnSchedule` BOOLEAN NOT NULL DEFAULT true,
    PRIMARY KEY (`venueId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `service`
    ADD COLUMN `warnWhenTeamMissing` BOOLEAN NOT NULL DEFAULT false;
