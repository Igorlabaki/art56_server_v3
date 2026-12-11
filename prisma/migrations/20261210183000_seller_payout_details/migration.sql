-- Additive payout identity. Existing rows stay valid with NULL.
ALTER TABLE `partnership`
    ADD COLUMN `sellerLegalName` VARCHAR(120) NULL,
    ADD COLUMN `sellerWhatsapp` VARCHAR(20) NULL,
    ADD COLUMN `sellerEmail` VARCHAR(120) NULL,
    ADD COLUMN `sellerPix` VARCHAR(77) NULL,
    ADD COLUMN `sellerDocument` VARCHAR(14) NULL,
    ADD COLUMN `sellerHolderName` VARCHAR(120) NULL;
