-- AlterTable
ALTER TABLE "Unit" ALTER COLUMN "erpSerial" SET DATA TYPE VARCHAR(32);

ALTER TABLE "Unit" DROP CONSTRAINT IF EXISTS unit_erp_serial_format;
ALTER TABLE "Unit" ADD CONSTRAINT unit_erp_serial_format CHECK ("erpSerial" ~ '^[1-9][0-9]{9,15}$');
