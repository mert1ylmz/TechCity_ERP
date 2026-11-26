-- AlterEnum
ALTER TYPE "BarcodeType" ADD VALUE IF NOT EXISTS 'N11_CODE';

-- AlterEnum
ALTER TYPE "SupplierChannel" ADD VALUE IF NOT EXISTS 'N11';

-- CreateEnum
CREATE TYPE "MarketplaceChannel" AS ENUM ('TRENDYOL', 'HEPSIBURADA', 'N11', 'IDEFIX', 'AMAZON');

-- CreateEnum
CREATE TYPE "MarketplacePublishMode" AS ENUM ('CATALOG_MATCH', 'NEW_CATALOG');

-- CreateEnum
CREATE TYPE "MarketplaceListingStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'ACTIVE', 'PAUSED', 'REJECTED');

-- CreateEnum
CREATE TYPE "MarketplaceSyncJobStatus" AS ENUM ('QUEUED', 'SUBMITTED', 'COMPLETED', 'PARTIAL', 'FAILED', 'DLQ');

-- CreateEnum
CREATE TYPE "MarketplaceSyncDirection" AS ENUM ('OUTBOUND', 'INBOUND');

-- CreateTable
CREATE TABLE "MarketplaceAccount" (
    "id" TEXT NOT NULL,
    "channel" "MarketplaceChannel" NOT NULL,
    "storeName" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isKillSwitchOn" BOOLEAN NOT NULL DEFAULT false,
    "credentialsEncrypted" TEXT NOT NULL,
    "credentialsHint" TEXT NOT NULL,
    "webhookSecretEncrypted" TEXT,
    "defaultSafetyStock" INTEGER NOT NULL DEFAULT 0,
    "defaultAllowedGrades" "QcGrade"[] DEFAULT ARRAY['A', 'B']::"QcGrade"[],
    "priceRulesJson" JSONB,
    "lastValidatedAt" TIMESTAMP(3),
    "lastValidationOk" BOOLEAN,
    "lastValidationMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplaceAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceListing" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "variantId" TEXT,
    "equivalenceGroupId" TEXT,
    "publishMode" "MarketplacePublishMode" NOT NULL DEFAULT 'CATALOG_MATCH',
    "externalProductId" TEXT,
    "externalSku" TEXT,
    "externalBarcode" TEXT,
    "listingStatus" "MarketplaceListingStatus" NOT NULL DEFAULT 'DRAFT',
    "isEnabled" BOOLEAN NOT NULL DEFAULT false,
    "allowedGrades" "QcGrade"[] DEFAULT ARRAY['A', 'B']::"QcGrade"[],
    "safetyStock" INTEGER NOT NULL DEFAULT 0,
    "stockVersion" INTEGER NOT NULL DEFAULT 1,
    "priceRuleJson" JSONB,
    "minAllowedPrice" DECIMAL(12,2),
    "lastSyncedStock" INTEGER,
    "lastSyncedPrice" DECIMAL(12,2),
    "lastSyncedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplaceListing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceSyncJob" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "jobType" TEXT NOT NULL,
    "direction" "MarketplaceSyncDirection" NOT NULL DEFAULT 'OUTBOUND',
    "priority" INTEGER NOT NULL DEFAULT 5,
    "idempotencyKey" TEXT NOT NULL,
    "externalBatchId" TEXT,
    "status" "MarketplaceSyncJobStatus" NOT NULL DEFAULT 'QUEUED',
    "payloadSummary" JSONB,
    "resultSummary" JSONB,
    "errorSummary" TEXT,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "nextAttemptAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplaceSyncJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceApiLog" (
    "id" BIGSERIAL NOT NULL,
    "accountId" TEXT,
    "syncJobId" TEXT,
    "correlationId" TEXT NOT NULL,
    "channel" "MarketplaceChannel" NOT NULL,
    "method" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "httpStatus" INTEGER,
    "requestMaskedJson" JSONB,
    "responseMaskedJson" JSONB,
    "latencyMs" INTEGER NOT NULL DEFAULT 0,
    "errorCategory" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketplaceApiLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceAccount_channel_storeName_key" ON "MarketplaceAccount"("channel", "storeName");

-- CreateIndex
CREATE INDEX "MarketplaceAccount_channel_isActive_idx" ON "MarketplaceAccount"("channel", "isActive");

-- CreateIndex
CREATE INDEX "MarketplaceListing_accountId_idx" ON "MarketplaceListing"("accountId");

-- CreateIndex
CREATE INDEX "MarketplaceListing_variantId_idx" ON "MarketplaceListing"("variantId");

-- CreateIndex
CREATE INDEX "MarketplaceListing_equivalenceGroupId_idx" ON "MarketplaceListing"("equivalenceGroupId");

-- CreateIndex
CREATE INDEX "MarketplaceListing_externalBarcode_idx" ON "MarketplaceListing"("externalBarcode");

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceSyncJob_idempotencyKey_key" ON "MarketplaceSyncJob"("idempotencyKey");

-- CreateIndex
CREATE INDEX "MarketplaceSyncJob_status_priority_nextAttemptAt_idx" ON "MarketplaceSyncJob"("status", "priority", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "MarketplaceSyncJob_accountId_createdAt_idx" ON "MarketplaceSyncJob"("accountId", "createdAt");

-- CreateIndex
CREATE INDEX "MarketplaceApiLog_channel_createdAt_idx" ON "MarketplaceApiLog"("channel", "createdAt");

-- CreateIndex
CREATE INDEX "MarketplaceApiLog_accountId_createdAt_idx" ON "MarketplaceApiLog"("accountId", "createdAt");

-- CreateIndex
CREATE INDEX "MarketplaceApiLog_correlationId_idx" ON "MarketplaceApiLog"("correlationId");

-- AddForeignKey
ALTER TABLE "MarketplaceListing" ADD CONSTRAINT "MarketplaceListing_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "MarketplaceAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceListing" ADD CONSTRAINT "MarketplaceListing_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "Variant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceListing" ADD CONSTRAINT "MarketplaceListing_equivalenceGroupId_fkey" FOREIGN KEY ("equivalenceGroupId") REFERENCES "ProductEquivalenceGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceSyncJob" ADD CONSTRAINT "MarketplaceSyncJob_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "MarketplaceAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceApiLog" ADD CONSTRAINT "MarketplaceApiLog_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "MarketplaceAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceApiLog" ADD CONSTRAINT "MarketplaceApiLog_syncJobId_fkey" FOREIGN KEY ("syncJobId") REFERENCES "MarketplaceSyncJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;
