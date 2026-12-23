-- The search looks a task up by its external id and a submission by its
-- reference, in every project of an organisation at once. Without these each
-- key that is typed reads the whole table (docs/architecture.md, "Search").
-- Both are indexes on an expression, which the Prisma schema has no words for.

-- An external id is whatever a file says and has no greatest length; an index
-- row has one. The search never looks for more than 100 characters.
CREATE INDEX "Task_external_id_idx" ON "Task"("projectId", left("externalId", 100));

-- The reference is the end of the id (app/domain/reference.ts).
CREATE INDEX "Assignment_ref_idx" ON "Assignment"(right("id", 6));
