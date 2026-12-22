-- The columns of a row that say which model wrote each side of a comparison.
-- Empty: the project names none.
ALTER TABLE "Project" ADD COLUMN "modelColumns" JSONB;
