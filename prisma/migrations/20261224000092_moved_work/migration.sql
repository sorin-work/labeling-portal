-- Work that was done in another tool. Its result is on the task and says where
-- it came from; there is no Assignment for it, so nothing that counts
-- submissions sees it.
ALTER TYPE "ImportFormat" ADD VALUE 'CONLL';
ALTER TYPE "ImportFormat" ADD VALUE 'YOLO';

ALTER TABLE "Batch" ADD COLUMN "importReport" JSONB,
ADD COLUMN "importedFrom" TEXT;

ALTER TABLE "Task" ADD COLUMN "importedFrom" TEXT;
