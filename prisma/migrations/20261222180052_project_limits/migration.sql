-- An optional due date and budget per project, and when the managers were
-- last told that the forecast passes one of them.
ALTER TABLE "Project"
  ADD COLUMN "dueDate" DATE,
  ADD COLUMN "budgetCents" INTEGER,
  ADD COLUMN "dueNoticeAt" TIMESTAMP(3),
  ADD COLUMN "budgetNoticeAt" TIMESTAMP(3);

ALTER TABLE "Project" ADD CONSTRAINT "Project_budget_positive" CHECK ("budgetCents" > 0);
