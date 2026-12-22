-- What a task shows, as a hash that starts with the fields it was made from
-- (app/domain/content-hash.ts). Compared byte by byte, so that "every task
-- whose hash was made in another way" is a range of the index.
ALTER TABLE "Task" ADD COLUMN "contentHash" TEXT COLLATE "C";

-- What the import found: rows that were there already, and what became of them.
ALTER TABLE "Batch" ADD COLUMN "duplicates" JSONB;

-- CreateIndex
CREATE INDEX "Task_projectId_contentHash_idx" ON "Task"("projectId", "contentHash");

-- The tasks from before have no hash. This job adds one job per project that
-- fills them in. It gets more attempts than usual: while a new version is
-- rolled out, a process of the old one can take it and does not know its kind.
INSERT INTO "Job" ("id", "kind", "payload", "key", "runAt", "maxAttempts")
SELECT 'mig' || md5('task-hashes' || clock_timestamp()::text), 'task-hashes', '{}'::jsonb,
       'task-hashes', now() AT TIME ZONE 'UTC', 10
WHERE EXISTS (SELECT 1 FROM "Task");
