-- CreateTable
CREATE TABLE "PaymentSetting" (
    "id" TEXT NOT NULL,
    "kpayNumber" TEXT,
    "kpayName" TEXT,
    "wavepayNumber" TEXT,
    "wavepayName" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentSetting_pkey" PRIMARY KEY ("id")
);
