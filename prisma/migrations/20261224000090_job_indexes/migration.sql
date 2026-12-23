-- Finished jobs and messages stay in their tables, for weeks or for good. What
-- is asked every few seconds is about the few that are open, or that failed
-- lately, so each gets an index with only those rows. Prisma has no way to
-- write a partial index in the schema and leaves them alone.

-- CreateIndex
CREATE INDEX "Job_open_runAt_idx" ON "Job"("runAt") WHERE "doneAt" IS NULL AND "failedAt" IS NULL;

-- CreateIndex
CREATE INDEX "Job_failedAt_idx" ON "Job"("failedAt") WHERE "failedAt" IS NOT NULL;

-- CreateIndex
CREATE INDEX "WebhookMessage_failed_finishedAt_idx" ON "WebhookMessage"("finishedAt") WHERE state = 'FAILED';
