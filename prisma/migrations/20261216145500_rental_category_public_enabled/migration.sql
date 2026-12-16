ALTER TABLE `venue_rental_category`
    ADD COLUMN `publicEnabled` BOOLEAN NOT NULL DEFAULT false;

UPDATE `venue_rental_category` AS category
INNER JOIN `venue` ON `venue`.`id` = category.`venueId`
SET category.`publicEnabled` = 1
WHERE `venue`.`rentalCategoriesPublicEnabled` = 1
  AND category.`archivedAt` IS NULL;
