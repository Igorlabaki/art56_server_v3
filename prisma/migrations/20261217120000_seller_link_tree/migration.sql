ALTER TABLE `partnership`
    ADD COLUMN `linkTreeCode` VARCHAR(64) NULL,
    ADD COLUMN `linkTreeDigest` BINARY(32) NULL,
    ADD COLUMN `linkTreeVersion` INTEGER NOT NULL DEFAULT 0,
    ADD UNIQUE INDEX `partnership_linkTreeDigest_key` (`linkTreeDigest`);
