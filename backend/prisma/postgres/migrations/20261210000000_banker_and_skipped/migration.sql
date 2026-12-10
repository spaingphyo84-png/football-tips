-- AlterTable
ALTER TABLE "Prediction" ADD COLUMN "isBanker" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Prediction" ADD COLUMN "isSkipped" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "Prediction_isBanker_idx" ON "Prediction"("isBanker");

-- CreateIndex
CREATE INDEX "Prediction_isSkipped_idx" ON "Prediction"("isSkipped");
