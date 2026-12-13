-- Add anchor and sale prices for VIP discount promotions.
ALTER TABLE "Plan" ADD COLUMN "originalPrice" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Plan" ADD COLUMN "salePrice" INTEGER NOT NULL DEFAULT 0;
