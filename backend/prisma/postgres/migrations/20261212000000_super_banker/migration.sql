-- AlterTable
ALTER TABLE "Prediction" ADD COLUMN "isSuperBanker" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "Prediction_isSuperBanker_idx" ON "Prediction"("isSuperBanker");
