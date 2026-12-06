ALTER TABLE `proposal` ADD COLUMN `extraHourPriceCents` INTEGER NULL;
ALTER TABLE `proposalService` ADD COLUMN `negotiatedPrice` BOOLEAN NOT NULL DEFAULT false;
