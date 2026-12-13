-- Encourage longer plans with a lower effective daily rate.
UPDATE "Plan" SET "originalPrice" = 5000, "salePrice" = 2500, "priceMMK" = 2500
WHERE "durationDays" = 1;
UPDATE "Plan" SET "originalPrice" = 30000, "salePrice" = 15000, "priceMMK" = 15000
WHERE "durationDays" = 7;
UPDATE "Plan" SET "originalPrice" = 116000, "salePrice" = 58000, "priceMMK" = 58000
WHERE "durationDays" = 30;
