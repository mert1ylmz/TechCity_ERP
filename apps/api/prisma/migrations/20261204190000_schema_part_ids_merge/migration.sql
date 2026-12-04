-- Benzersiz parça ID'leri (mevcut parçalara geriye dönük atanır)
CREATE SEQUENCE IF NOT EXISTS schema_part_no_seq START WITH 1;
CREATE SEQUENCE IF NOT EXISTS part_merge_no_seq START WITH 1;

ALTER TABLE "SchemaPart" ADD COLUMN "partNo" TEXT;
UPDATE "SchemaPart" SET "partNo" = 'PRC-' || lpad(nextval('schema_part_no_seq')::text, 6, '0')
WHERE "partNo" IS NULL;
ALTER TABLE "SchemaPart" ALTER COLUMN "partNo" SET NOT NULL;
ALTER TABLE "SchemaPart" ALTER COLUMN "partNo" SET DEFAULT ('PRC-'::text || lpad((nextval('schema_part_no_seq'::regclass))::text, 6, '0'));
ALTER TABLE "SchemaPart" ADD COLUMN "currentPartNo" TEXT;
CREATE UNIQUE INDEX "SchemaPart_partNo_key" ON "SchemaPart"("partNo");

-- CreateTable
CREATE TABLE "PartIdMerge" (
    "id" TEXT NOT NULL,
    "mergedPartNo" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "note" TEXT,
    "groupId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "splitById" TEXT,
    "splitAt" TIMESTAMP(3),
    "splitReason" TEXT,
    CONSTRAINT "PartIdMerge_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PartIdMergeMember" (
    "mergeId" TEXT NOT NULL,
    "schemaPartId" TEXT NOT NULL,
    "previousPartNo" TEXT NOT NULL,
    CONSTRAINT "PartIdMergeMember_pkey" PRIMARY KEY ("mergeId","schemaPartId")
);

CREATE UNIQUE INDEX "PartIdMerge_mergedPartNo_key" ON "PartIdMerge"("mergedPartNo");
CREATE INDEX "PartIdMerge_status_idx" ON "PartIdMerge"("status");
CREATE INDEX "PartIdMergeMember_schemaPartId_idx" ON "PartIdMergeMember"("schemaPartId");

ALTER TABLE "PartIdMerge" ADD CONSTRAINT "PartIdMerge_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "PartCompatibilityGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PartIdMergeMember" ADD CONSTRAINT "PartIdMergeMember_mergeId_fkey" FOREIGN KEY ("mergeId") REFERENCES "PartIdMerge"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PartIdMergeMember" ADD CONSTRAINT "PartIdMergeMember_schemaPartId_fkey" FOREIGN KEY ("schemaPartId") REFERENCES "SchemaPart"("id") ON DELETE CASCADE ON UPDATE CASCADE;
