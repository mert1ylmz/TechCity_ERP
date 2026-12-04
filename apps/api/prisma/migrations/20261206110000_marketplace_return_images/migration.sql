-- İade kalemlerine sonradan iliştirilebilen görseller
CREATE TABLE "MarketplaceReturnImage" (
    "id" TEXT NOT NULL,
    "returnItemId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "uploadedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketplaceReturnImage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "MarketplaceReturnImage_returnItemId_idx" ON "MarketplaceReturnImage"("returnItemId");

ALTER TABLE "MarketplaceReturnImage" ADD CONSTRAINT "MarketplaceReturnImage_returnItemId_fkey" FOREIGN KEY ("returnItemId") REFERENCES "MarketplaceReturnItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
