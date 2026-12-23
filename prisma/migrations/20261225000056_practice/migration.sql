-- AlterEnum
ALTER TYPE "PayRunLineKind" ADD VALUE 'PRACTICE';

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "practicePaid" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "PracticeTask" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "data" JSONB NOT NULL,
    "answer" JSONB NOT NULL,
    "explanation" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "PracticeTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PracticeAnswer" (
    "id" TEXT NOT NULL,
    "practiceTaskId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "firstAnswer" JSONB NOT NULL,
    "firstRight" BOOLEAN NOT NULL,
    "firstAt" TIMESTAMP(3) NOT NULL,
    "instructions" INTEGER,
    "lastAnswer" JSONB NOT NULL,
    "lastRight" BOOLEAN NOT NULL,
    "lastAt" TIMESTAMP(3) NOT NULL,
    "tries" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "PracticeAnswer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PracticePay" (
    "id" TEXT NOT NULL,
    "practiceTaskId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "payMode" "PayMode" NOT NULL,
    "rateCents" INTEGER NOT NULL,
    "seconds" INTEGER NOT NULL DEFAULT 0,
    "payableAt" TIMESTAMP(3) NOT NULL,
    "payRunId" TEXT,

    CONSTRAINT "PracticePay_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PracticeTask_projectId_position_key" ON "PracticeTask"("projectId", "position");

-- CreateIndex
CREATE INDEX "PracticeAnswer_userId_idx" ON "PracticeAnswer"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "PracticeAnswer_practiceTaskId_userId_key" ON "PracticeAnswer"("practiceTaskId", "userId");

-- CreateIndex
CREATE INDEX "PracticePay_projectId_payableAt_idx" ON "PracticePay"("projectId", "payableAt");

-- CreateIndex
CREATE INDEX "PracticePay_userId_payableAt_idx" ON "PracticePay"("userId", "payableAt");

-- CreateIndex
CREATE INDEX "PracticePay_payRunId_idx" ON "PracticePay"("payRunId");

-- CreateIndex
CREATE UNIQUE INDEX "PracticePay_practiceTaskId_userId_key" ON "PracticePay"("practiceTaskId", "userId");

-- AddForeignKey
ALTER TABLE "PracticeTask" ADD CONSTRAINT "PracticeTask_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PracticeAnswer" ADD CONSTRAINT "PracticeAnswer_practiceTaskId_fkey" FOREIGN KEY ("practiceTaskId") REFERENCES "PracticeTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PracticeAnswer" ADD CONSTRAINT "PracticeAnswer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PracticePay" ADD CONSTRAINT "PracticePay_practiceTaskId_fkey" FOREIGN KEY ("practiceTaskId") REFERENCES "PracticeTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PracticePay" ADD CONSTRAINT "PracticePay_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PracticePay" ADD CONSTRAINT "PracticePay_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PracticePay" ADD CONSTRAINT "PracticePay_payRunId_fkey" FOREIGN KEY ("payRunId") REFERENCES "PayRun"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- What a first try pays is fixed when it is made, as for reviews
-- (review_pay_is_final); only the run is written later, once.
CREATE FUNCTION "practice_pay_is_final"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'the pay for practice cannot be removed' USING ERRCODE = '42501';
  END IF;
  IF ROW(NEW.id, NEW."practiceTaskId", NEW."projectId", NEW."userId", NEW."payMode",
         NEW."rateCents", NEW.seconds, NEW."payableAt")
     IS DISTINCT FROM
     ROW(OLD.id, OLD."practiceTaskId", OLD."projectId", OLD."userId", OLD."payMode",
         OLD."rateCents", OLD.seconds, OLD."payableAt")
     OR (OLD."payRunId" IS NOT NULL AND NEW."payRunId" IS DISTINCT FROM OLD."payRunId")
  THEN
    RAISE EXCEPTION 'the pay for practice cannot be changed' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "PracticePay_is_final"
BEFORE UPDATE OR DELETE ON "PracticePay"
FOR EACH ROW EXECUTE FUNCTION "practice_pay_is_final"();

-- Nothing becomes payable inside a closed period, by the rule and the lock of
-- the other kinds of pay.
CREATE TRIGGER "PracticePay_payable_not_in_closed_run"
BEFORE INSERT ON "PracticePay"
FOR EACH ROW EXECUTE FUNCTION "pay_not_in_closed_run"();
