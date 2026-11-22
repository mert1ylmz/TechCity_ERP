-- CreateEnum
CREATE TYPE "BatchStage" AS ENUM ('IMPORTED', 'ASSIGNED', 'CARD_WORK', 'CARDS_DONE', 'PRE_ACCEPT', 'IN_TRANSIT', 'GOODS_RECEIVING', 'GOODS_RECEIVED');

-- CreateEnum
CREATE TYPE "TripStatus" AS ENUM ('ASSIGNED', 'ACCEPTED', 'EN_ROUTE', 'AT_SUPPLIER', 'PRE_ACCEPTING', 'PRE_ACCEPT_DONE', 'IN_TRANSIT', 'HANDED_OVER', 'RECEIVING', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DocumentType" AS ENUM ('WAYBILL', 'INVOICE', 'EXCEL', 'PHOTO', 'OTHER');

-- AlterEnum
ALTER TYPE "UnitStatus" ADD VALUE 'PRE_ACCEPTED';

-- AlterTable
ALTER TABLE "PurchaseBatch" ADD COLUMN     "assignedAt" TIMESTAMP(3),
ADD COLUMN     "assignedById" TEXT,
ADD COLUMN     "assignedToId" TEXT,
ADD COLUMN     "assignmentAcceptedAt" TIMESTAMP(3),
ADD COLUMN     "cardWorkCompletedAt" TIMESTAMP(3),
ADD COLUMN     "cardWorkCompletedById" TEXT,
ADD COLUMN     "cardWorkStartedAt" TIMESTAMP(3),
ADD COLUMN     "cardWorkStartedById" TEXT,
ADD COLUMN     "purchasedById" TEXT,
ADD COLUMN     "stage" "BatchStage" NOT NULL DEFAULT 'IMPORTED';

-- AlterTable
ALTER TABLE "PurchaseBatchItem" ADD COLUMN     "goodsReceivedQty" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Unit" ADD COLUMN     "goodsReceivedAt" TIMESTAMP(3),
ADD COLUMN     "goodsReceivedById" TEXT,
ADD COLUMN     "preAcceptTripId" TEXT,
ADD COLUMN     "preAcceptedAt" TIMESTAMP(3),
ADD COLUMN     "preAcceptedById" TEXT;

-- CreateTable
CREATE TABLE "PreAcceptTrip" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "status" "TripStatus" NOT NULL DEFAULT 'ASSIGNED',
    "assignedToId" TEXT NOT NULL,
    "assignedById" TEXT,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedAt" TIMESTAMP(3),
    "destinationName" TEXT NOT NULL,
    "destinationNote" TEXT,
    "vehiclePlate" TEXT,
    "driverName" TEXT,
    "departedAt" TIMESTAMP(3),
    "arrivedAtSupplierAt" TIMESTAMP(3),
    "preAcceptStartedAt" TIMESTAMP(3),
    "preAcceptCompletedAt" TIMESTAMP(3),
    "loadedAt" TIMESTAMP(3),
    "arrivedAtWarehouseAt" TIMESTAMP(3),
    "handedOverToId" TEXT,
    "handedOverAt" TIMESTAMP(3),
    "receiverAcceptedAt" TIMESTAMP(3),
    "goodsReceiveStartedAt" TIMESTAMP(3),
    "goodsReceiveCompletedAt" TIMESTAMP(3),
    "completionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PreAcceptTrip_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessEvent" (
    "id" BIGSERIAL NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT,
    "eventType" TEXT NOT NULL,
    "batchId" TEXT,
    "tripId" TEXT,
    "targetUserId" TEXT,
    "note" TEXT,
    "data" JSONB,

    CONSTRAINT "ProcessEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Document" (
    "id" TEXT NOT NULL,
    "type" "DocumentType" NOT NULL DEFAULT 'OTHER',
    "title" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "storagePath" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "note" TEXT,
    "batchId" TEXT,
    "tripId" TEXT,
    "uploadedById" TEXT,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Document_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PreAcceptTrip_batchId_idx" ON "PreAcceptTrip"("batchId");

-- CreateIndex
CREATE INDEX "PreAcceptTrip_assignedToId_idx" ON "PreAcceptTrip"("assignedToId");

-- CreateIndex
CREATE INDEX "PreAcceptTrip_handedOverToId_idx" ON "PreAcceptTrip"("handedOverToId");

-- CreateIndex
CREATE INDEX "PreAcceptTrip_status_idx" ON "PreAcceptTrip"("status");

-- CreateIndex
CREATE INDEX "ProcessEvent_batchId_at_idx" ON "ProcessEvent"("batchId", "at");

-- CreateIndex
CREATE INDEX "ProcessEvent_tripId_at_idx" ON "ProcessEvent"("tripId", "at");

-- CreateIndex
CREATE INDEX "ProcessEvent_actorId_idx" ON "ProcessEvent"("actorId");

-- CreateIndex
CREATE INDEX "ProcessEvent_targetUserId_idx" ON "ProcessEvent"("targetUserId");

-- CreateIndex
CREATE INDEX "Document_type_idx" ON "Document"("type");

-- CreateIndex
CREATE INDEX "Document_batchId_idx" ON "Document"("batchId");

-- CreateIndex
CREATE INDEX "Document_tripId_idx" ON "Document"("tripId");

-- CreateIndex
CREATE INDEX "Document_uploadedAt_idx" ON "Document"("uploadedAt");

-- CreateIndex
CREATE INDEX "PurchaseBatch_stage_idx" ON "PurchaseBatch"("stage");

-- CreateIndex
CREATE INDEX "PurchaseBatch_assignedToId_idx" ON "PurchaseBatch"("assignedToId");

-- CreateIndex
CREATE INDEX "Unit_preAcceptTripId_idx" ON "Unit"("preAcceptTripId");

-- AddForeignKey
ALTER TABLE "Unit" ADD CONSTRAINT "Unit_preAcceptTripId_fkey" FOREIGN KEY ("preAcceptTripId") REFERENCES "PreAcceptTrip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PreAcceptTrip" ADD CONSTRAINT "PreAcceptTrip_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "PurchaseBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessEvent" ADD CONSTRAINT "ProcessEvent_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "PurchaseBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessEvent" ADD CONSTRAINT "ProcessEvent_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "PreAcceptTrip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "PurchaseBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "PreAcceptTrip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Süreç olay defteri salt-eklemelidir (kim / ne zaman kaydı değiştirilemez, silinemez)
CREATE TRIGGER process_event_immutable
  BEFORE UPDATE OR DELETE ON "ProcessEvent"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Belge arşivinden belge silinemez (yalnızca yeni belge eklenir)
CREATE OR REPLACE FUNCTION forbid_document_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Belge arşivinden belge silinemez';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER document_no_delete
  BEFORE DELETE ON "Document"
  FOR EACH ROW EXECUTE FUNCTION forbid_document_delete();

-- Geriye dönük doldurma: mevcut partiler ve cihazlar
UPDATE "PurchaseBatch" SET "purchasedById" = "createdById" WHERE "purchasedById" IS NULL;
UPDATE "PurchaseBatch" SET "stage" = 'GOODS_RECEIVED' WHERE "status" = 'COMPLETED';
UPDATE "PurchaseBatch" SET "stage" = 'GOODS_RECEIVING' WHERE "status" = 'RECEIVING';
UPDATE "PurchaseBatchItem" SET "goodsReceivedQty" = "receivedQty";
UPDATE "Unit"
  SET "preAcceptedAt" = "createdAt", "goodsReceivedAt" = "createdAt"
  WHERE "purchaseBatchId" IS NOT NULL AND "preAcceptedAt" IS NULL;
