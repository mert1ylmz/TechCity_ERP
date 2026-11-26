ALTER TABLE "Category" ADD COLUMN "qcTargetMinutes" INTEGER;
ALTER TABLE "QcInspection" ADD COLUMN "durationSeconds" INTEGER;
UPDATE "QcInspection"
SET "durationSeconds" = GREATEST(0, ROUND(EXTRACT(EPOCH FROM ("completedAt" - "startedAt")))::INTEGER)
WHERE "completedAt" IS NOT NULL AND "durationSeconds" IS NULL;
CREATE INDEX "QcInspection_inspectorId_completedAt_idx" ON "QcInspection"("inspectorId", "completedAt");
CREATE INDEX "QcInspection_completedAt_idx" ON "QcInspection"("completedAt");
