-- AlterTable
ALTER TABLE "Prediction" ADD COLUMN "displayOrder" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "Prediction_displayOrder_idx" ON "Prediction"("displayOrder");
