-- AlterTable
ALTER TABLE "Review" ADD COLUMN     "answer" JSONB;

-- Decisions from before this column: fill in what is known for certain.
-- A dispute kept a copy of the answer its decision was about.
UPDATE "Review" r
SET "answer" = d."answer"
FROM "Dispute" d
WHERE d."reviewId" = r."id"
  AND jsonb_typeof(d."answer") = 'object';

-- A decided submission still has the answer its latest decision was about: only
-- a resubmission replaces it, and that makes the submission wait for review
-- again. Earlier rounds that were replaced already stay empty.
UPDATE "Review" r
SET "answer" = a."answer"
FROM "Assignment" a
WHERE a."id" = r."assignmentId"
  AND r."answer" IS NULL
  AND a."reviewStatus" <> 'PENDING'
  AND NOT EXISTS (
    SELECT 1 FROM "Review" later
    WHERE later."assignmentId" = r."assignmentId"
      AND (later."createdAt", later."id") > (r."createdAt", r."id")
  );
