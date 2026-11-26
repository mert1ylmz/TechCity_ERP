-- AlterTable
ALTER TABLE "Product"
ADD COLUMN "pixaReviewPending" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "pixaReviewedAt" TIMESTAMP(3),
ADD COLUMN "pixaReviewedById" TEXT,
ADD COLUMN "pixaReviewedByName" TEXT;

-- CreateTable
CREATE TABLE "PixaCatalogItem" (
    "id" TEXT NOT NULL,
    "pixaProductId" TEXT NOT NULL,
    "barcode" TEXT,
    "sku" TEXT,
    "sku2" TEXT,
    "name" TEXT NOT NULL,
    "brand" TEXT,
    "shortDescription" TEXT,
    "description" TEXT,
    "imageUrl" TEXT,
    "sourceFileName" TEXT,
    "uploadedById" TEXT,
    "uploadedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PixaCatalogItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Product_pixaReviewPending_idx" ON "Product"("pixaReviewPending");

-- CreateIndex
CREATE UNIQUE INDEX "PixaCatalogItem_pixaProductId_key" ON "PixaCatalogItem"("pixaProductId");

-- CreateIndex
CREATE INDEX "PixaCatalogItem_barcode_idx" ON "PixaCatalogItem"("barcode");

-- CreateIndex
CREATE INDEX "PixaCatalogItem_sku_idx" ON "PixaCatalogItem"("sku");

-- CreateIndex
CREATE INDEX "PixaCatalogItem_sku2_idx" ON "PixaCatalogItem"("sku2");

-- CreateIndex
CREATE INDEX "PixaCatalogItem_name_idx" ON "PixaCatalogItem"("name");
