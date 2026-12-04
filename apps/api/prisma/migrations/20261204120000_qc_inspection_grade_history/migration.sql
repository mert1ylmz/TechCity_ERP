-- AlterTable
ALTER TABLE "QcInspection"
  ADD COLUMN "isReinspection" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "previousGrade" "QcGrade",
  ADD COLUMN "gradeChangeReason" TEXT;
