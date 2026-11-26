-- CreateTable
CREATE TABLE "MarketplaceCategoryMapping" (
    "id" TEXT NOT NULL,
    "channel" "MarketplaceChannel" NOT NULL,
    "categoryId" TEXT NOT NULL,
    "externalCategoryId" TEXT NOT NULL,
    "externalCategoryPath" TEXT NOT NULL,
    "shipmentTemplate" TEXT,
    "preparingDay" INTEGER NOT NULL DEFAULT 3,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplaceCategoryMapping_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceAttributeMapping" (
    "id" TEXT NOT NULL,
    "categoryMappingId" TEXT NOT NULL,
    "externalAttributeId" TEXT NOT NULL,
    "externalAttributeName" TEXT NOT NULL,
    "isRequired" BOOLEAN NOT NULL DEFAULT false,
    "erpAttributeKey" TEXT,
    "defaultValue" TEXT,
    "valueMapJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplaceAttributeMapping_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceBrandMapping" (
    "id" TEXT NOT NULL,
    "channel" "MarketplaceChannel" NOT NULL,
    "brandId" TEXT NOT NULL,
    "externalBrandId" TEXT NOT NULL,
    "externalBrandName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplaceBrandMapping_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceCategoryMapping_channel_categoryId_key" ON "MarketplaceCategoryMapping"("channel", "categoryId");

-- CreateIndex
CREATE INDEX "MarketplaceCategoryMapping_channel_externalCategoryId_idx" ON "MarketplaceCategoryMapping"("channel", "externalCategoryId");

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceAttributeMapping_categoryMappingId_externalAttr_key" ON "MarketplaceAttributeMapping"("categoryMappingId", "externalAttributeId");

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceBrandMapping_channel_brandId_key" ON "MarketplaceBrandMapping"("channel", "brandId");

-- AddForeignKey
ALTER TABLE "MarketplaceCategoryMapping" ADD CONSTRAINT "MarketplaceCategoryMapping_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceAttributeMapping" ADD CONSTRAINT "MarketplaceAttributeMapping_categoryMappingId_fkey" FOREIGN KEY ("categoryMappingId") REFERENCES "MarketplaceCategoryMapping"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceBrandMapping" ADD CONSTRAINT "MarketplaceBrandMapping_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;
