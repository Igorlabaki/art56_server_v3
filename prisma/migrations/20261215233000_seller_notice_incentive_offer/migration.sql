-- Enum aditivo. Nao aplicar na main sem deploy request aprovado.
ALTER TABLE `seller_notice` MODIFY `kind` ENUM('REFERRAL', 'COMMISSION_DUE', 'COMMISSION_PAID', 'COMMISSION_REVIEW', 'ACCESS_DISABLED', 'INCENTIVE_OFFER') NOT NULL;
