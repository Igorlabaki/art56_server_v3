ALTER TABLE `venue_event_pendencies_settings`
    ADD COLUMN `warnContract` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `warnPayment` BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE `document`
    ADD COLUMN `isSignedContract` BOOLEAN NOT NULL DEFAULT false;
