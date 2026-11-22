-- AlterTable
ALTER TABLE "Product"
    ADD COLUMN "imageUrl" TEXT,
    ADD COLUMN "images" TEXT[] DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN "sourceUrl" TEXT;
