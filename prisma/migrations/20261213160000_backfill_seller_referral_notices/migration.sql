INSERT INTO `seller_notice` (`id`, `partnershipId`, `venueId`, `kind`, `sourceKey`, `createdAt`, `readAt`)
SELECT UUID(), referral.`partnershipId`, referral.`venueId`, 'REFERRAL',
       CONCAT('referral:', referral.`id`), referral.`attributedAt`, referral.`attributedAt`
FROM `referral` AS referral
JOIN `partnership` AS seller
  ON seller.`id` = referral.`partnershipId` AND seller.`venueId` = referral.`venueId`
WHERE seller.`sellerManaged` = TRUE
ON DUPLICATE KEY UPDATE `readAt` = `seller_notice`.`readAt`;
