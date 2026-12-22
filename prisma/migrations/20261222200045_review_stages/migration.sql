-- Review stages a project can define: an ordered list on the project, the
-- stage a submission waits in (or was sent back from), and the stage each
-- decision was made in. Every column is empty for what exists: a project
-- without stages has one review, as before, and no row is rewritten.
ALTER TABLE "Project" ADD COLUMN "reviewStages" JSONB;

ALTER TABLE "Assignment" ADD COLUMN "reviewStage" TEXT;

ALTER TABLE "Review"
  ADD COLUMN "stage" TEXT,
  ADD COLUMN "stageName" TEXT;

-- a later stage sent the work back to the stage before it, not to the annotator
ALTER TYPE "ReviewDecision" ADD VALUE 'RETURN';
