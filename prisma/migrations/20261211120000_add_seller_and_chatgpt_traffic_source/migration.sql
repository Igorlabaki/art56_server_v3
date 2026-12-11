-- Enum aditivo. Nao aplicar na main sem deploy request aprovado.
ALTER TABLE `proposal` MODIFY `trafficSource` ENUM('AIRBNB', 'GOOGLE', 'INSTAGRAM', 'TIKTOK', 'OTHER', 'FRIEND', 'FACEBOOK', 'SELLER', 'CHATGPT') NOT NULL;

ALTER TABLE `expense` MODIFY `trafficSource` ENUM('AIRBNB', 'GOOGLE', 'INSTAGRAM', 'TIKTOK', 'OTHER', 'FRIEND', 'FACEBOOK', 'SELLER', 'CHATGPT') NULL;
