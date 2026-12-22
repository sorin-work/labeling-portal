-- What was wrong, picked from a list. The project's list is empty until
-- somebody edits it, and an audit's is empty when it was drawn before this
-- migration: both then read the standard list. Constant defaults, so no table
-- is rewritten.
ALTER TABLE "Project" ADD COLUMN "errorCategories" JSONB,
ADD COLUMN "errorCategoryRequired" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Review" ADD COLUMN "categories" JSONB NOT NULL DEFAULT '[]';

ALTER TABLE "QualityAudit" ADD COLUMN "categories" JSONB;
