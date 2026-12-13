-- Reject reused payment receipts by storing a SHA-256 digest of the image.
ALTER TABLE "Payment" ADD COLUMN "receiptHash" TEXT;
CREATE UNIQUE INDEX "Payment_receiptHash_key" ON "Payment"("receiptHash");
