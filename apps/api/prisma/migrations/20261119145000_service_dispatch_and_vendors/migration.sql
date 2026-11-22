-- CreateEnum
CREATE TYPE "ServiceDispatchStatus" AS ENUM ('PREPARED', 'IN_TRANSIT', 'DELIVERED', 'COMPLETED', 'CANCELLED');

-- AlterTable
ALTER TABLE "ProcessEvent" ADD COLUMN "serviceDispatchId" TEXT;

-- AlterTable
ALTER TABLE "ServiceTicket" ADD COLUMN "ticketNo" TEXT,
ADD COLUMN "vendorId" TEXT,
ALTER COLUMN "type" SET DEFAULT 'EXTERNAL';

-- CreateTable
CREATE TABLE "AuthorizedVendor" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "brand" TEXT NOT NULL,
    "contactName" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "address" TEXT,
    "city" TEXT,
    "notes" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuthorizedVendor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceDispatch" (
    "id" TEXT NOT NULL,
    "dispatchNo" TEXT NOT NULL,
    "status" "ServiceDispatchStatus" NOT NULL DEFAULT 'PREPARED',
    "vendorId" TEXT NOT NULL,
    "brand" TEXT,
    "carrierId" TEXT,
    "warehouseManagerId" TEXT,
    "internalHandoverAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "deliveredToPerson" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceDispatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceDispatchItem" (
    "id" TEXT NOT NULL,
    "dispatchId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "serviceTicketId" TEXT,
    "issueDescription" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ServiceDispatchItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AuthorizedVendor_brand_idx" ON "AuthorizedVendor"("brand");

-- CreateIndex
CREATE INDEX "AuthorizedVendor_isActive_idx" ON "AuthorizedVendor"("isActive");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceDispatch_dispatchNo_key" ON "ServiceDispatch"("dispatchNo");

-- CreateIndex
CREATE INDEX "ServiceDispatch_status_idx" ON "ServiceDispatch"("status");

-- CreateIndex
CREATE INDEX "ServiceDispatch_vendorId_idx" ON "ServiceDispatch"("vendorId");

-- CreateIndex
CREATE INDEX "ServiceDispatch_dispatchNo_idx" ON "ServiceDispatch"("dispatchNo");

-- CreateIndex
CREATE INDEX "ServiceDispatchItem_unitId_idx" ON "ServiceDispatchItem"("unitId");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceDispatchItem_dispatchId_unitId_key" ON "ServiceDispatchItem"("dispatchId", "unitId");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceTicket_ticketNo_key" ON "ServiceTicket"("ticketNo");

-- CreateIndex
CREATE INDEX "ServiceTicket_ticketNo_idx" ON "ServiceTicket"("ticketNo");

-- CreateIndex
CREATE INDEX "ServiceTicket_vendorId_idx" ON "ServiceTicket"("vendorId");

-- CreateIndex
CREATE INDEX "ProcessEvent_serviceDispatchId_at_idx" ON "ProcessEvent"("serviceDispatchId", "at");

-- AddForeignKey
ALTER TABLE "ServiceTicket" ADD CONSTRAINT "ServiceTicket_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "AuthorizedVendor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceDispatch" ADD CONSTRAINT "ServiceDispatch_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "AuthorizedVendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceDispatchItem" ADD CONSTRAINT "ServiceDispatchItem_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "ServiceDispatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceDispatchItem" ADD CONSTRAINT "ServiceDispatchItem_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceDispatchItem" ADD CONSTRAINT "ServiceDispatchItem_serviceTicketId_fkey" FOREIGN KEY ("serviceTicketId") REFERENCES "ServiceTicket"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcessEvent" ADD CONSTRAINT "ProcessEvent_serviceDispatchId_fkey" FOREIGN KEY ("serviceDispatchId") REFERENCES "ServiceDispatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Sequences for document numbers
CREATE SEQUENCE IF NOT EXISTS service_dispatch_seq START WITH 33;
CREATE SEQUENCE IF NOT EXISTS service_ticket_seq START WITH 64;
