-- Preserve the original commercial identity and every dependent record.
-- Nullable UNIQUE contactId allows multiple sellers without a contact.
ALTER TABLE `partnership`
    ADD COLUMN `sellerName` VARCHAR(120) NULL,
    ADD COLUMN `sellerManaged` BOOLEAN NOT NULL DEFAULT false,
    MODIFY COLUMN `contactId` VARCHAR(191) NULL;

-- Preserve the name of existing valid linked records independently of future contact edits.
UPDATE `partnership` AS p
JOIN `contact` AS c ON c.`id` = p.`contactId` AND c.`venueId` = p.`venueId`
SET p.`sellerName` = LEFT(TRIM(c.`name`), 120)
WHERE p.`sellerName` IS NULL AND CHAR_LENGTH(TRIM(c.`name`)) > 0;
