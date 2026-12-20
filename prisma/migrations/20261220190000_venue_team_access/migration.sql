ALTER TABLE `contact`
  ADD COLUMN `linkedUserId` VARCHAR(191) NULL,
  MODIFY COLUMN `whatsapp` VARCHAR(191) NULL,
  ADD UNIQUE INDEX `contact_venueId_linkedUserId_key` (`venueId`, `linkedUserId`),
  ADD INDEX `contact_linkedUserId_idx` (`linkedUserId`);
