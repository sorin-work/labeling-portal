-- CreateEnum
CREATE TYPE "PayRunLineKind" AS ENUM ('WORK', 'REVIEW');

-- CreateEnum
CREATE TYPE "PayLineKind" AS ENUM ('LINE', 'CARRY');

-- CreateEnum
CREATE TYPE "PayLineState" AS ENUM ('WAITING', 'COUNTS', 'DECLINED', 'WITHDRAWN');

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "payLineLimitCents" INTEGER DEFAULT 10000;

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "reviewRateCents" INTEGER;

-- AlterTable
ALTER TABLE "ProjectTemplate" ADD COLUMN     "reviewRateCents" INTEGER;

-- AlterTable
ALTER TABLE "PayRunLine" ADD COLUMN     "kind" "PayRunLineKind" NOT NULL DEFAULT 'WORK';

-- CreateTable
CREATE TABLE "ReviewPay" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "rateCents" INTEGER NOT NULL,
    "payableAt" TIMESTAMP(3) NOT NULL,
    "payRunId" TEXT,

    CONSTRAINT "ReviewPay_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayLine" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "kind" "PayLineKind" NOT NULL DEFAULT 'LINE',
    "userId" TEXT NOT NULL,
    "userName" TEXT NOT NULL,
    "userEmail" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "projectId" TEXT,
    "projectName" TEXT,
    "day" DATE NOT NULL,
    "requestKey" TEXT NOT NULL,
    "madeById" TEXT NOT NULL,
    "madeByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "needsSecond" BOOLEAN NOT NULL DEFAULT false,
    "state" "PayLineState" NOT NULL,
    "decidedById" TEXT,
    "decidedByName" TEXT,
    "decidedAt" TIMESTAMP(3),
    "payableAt" TIMESTAMP(3),
    "payRunId" TEXT,
    "carriedFromRunId" TEXT,

    CONSTRAINT "PayLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReviewPay_reviewId_key" ON "ReviewPay"("reviewId");

-- CreateIndex
CREATE INDEX "ReviewPay_projectId_payableAt_idx" ON "ReviewPay"("projectId", "payableAt");

-- CreateIndex
CREATE INDEX "ReviewPay_userId_payableAt_idx" ON "ReviewPay"("userId", "payableAt");

-- CreateIndex
CREATE INDEX "ReviewPay_payRunId_idx" ON "ReviewPay"("payRunId");

-- CreateIndex
CREATE INDEX "PayLine_orgId_createdAt_idx" ON "PayLine"("orgId", "createdAt");

-- CreateIndex
CREATE INDEX "PayLine_orgId_payableAt_idx" ON "PayLine"("orgId", "payableAt");

-- CreateIndex
CREATE INDEX "PayLine_userId_payableAt_idx" ON "PayLine"("userId", "payableAt");

-- CreateIndex
CREATE INDEX "PayLine_projectId_idx" ON "PayLine"("projectId");

-- CreateIndex
CREATE INDEX "PayLine_payRunId_idx" ON "PayLine"("payRunId");

-- CreateIndex
CREATE UNIQUE INDEX "PayLine_orgId_requestKey_key" ON "PayLine"("orgId", "requestKey");

-- CreateIndex
CREATE UNIQUE INDEX "PayLine_carriedFromRunId_userId_key" ON "PayLine"("carriedFromRunId", "userId");

-- AddForeignKey
ALTER TABLE "ReviewPay" ADD CONSTRAINT "ReviewPay_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "Review"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewPay" ADD CONSTRAINT "ReviewPay_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewPay" ADD CONSTRAINT "ReviewPay_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewPay" ADD CONSTRAINT "ReviewPay_payRunId_fkey" FOREIGN KEY ("payRunId") REFERENCES "PayRun"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayLine" ADD CONSTRAINT "PayLine_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayLine" ADD CONSTRAINT "PayLine_payRunId_fkey" FOREIGN KEY ("payRunId") REFERENCES "PayRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayLine" ADD CONSTRAINT "PayLine_carriedFromRunId_fkey" FOREIGN KEY ("carriedFromRunId") REFERENCES "PayRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A rate of nothing is no rate: reviews are paid, or the column is empty.
ALTER TABLE "Project" ADD CONSTRAINT "Project_review_rate_above_zero"
  CHECK ("reviewRateCents" IS NULL OR "reviewRateCents" > 0);
ALTER TABLE "Organization" ADD CONSTRAINT "Organization_pay_line_limit_not_negative"
  CHECK ("payLineLimitCents" IS NULL OR "payLineLimitCents" >= 0);
ALTER TABLE "ReviewPay" ADD CONSTRAINT "ReviewPay_rate_above_zero" CHECK ("rateCents" > 0);

-- The rules of a pay line that must hold whatever writes it.
ALTER TABLE "PayLine"
  ADD CONSTRAINT "PayLine_amount_not_zero" CHECK ("amountCents" <> 0),
  ADD CONSTRAINT "PayLine_has_reason" CHECK (btrim(reason) <> ''),
  -- nobody makes a line for themselves; a run may carry over the pay of who closes it
  ADD CONSTRAINT "PayLine_not_for_oneself" CHECK (kind = 'CARRY' OR "madeById" <> "userId"),
  ADD CONSTRAINT "PayLine_carry_is_below_zero" CHECK (
    (kind = 'CARRY') = ("carriedFromRunId" IS NOT NULL)
    AND (kind = 'LINE' OR ("amountCents" < 0 AND state = 'COUNTS' AND NOT "needsSecond"))
  ),
  -- a payable date exactly when it counts, and only then a run
  ADD CONSTRAINT "PayLine_counts_has_payable_date" CHECK (
    (state = 'COUNTS') = ("payableAt" IS NOT NULL)
    AND ("payRunId" IS NULL OR state = 'COUNTS')
  ),
  -- the second person is a second person, and is not the one who gets the money
  ADD CONSTRAINT "PayLine_decided_by_another" CHECK (
    CASE
      WHEN state = 'WAITING' THEN "decidedById" IS NULL AND "needsSecond"
      WHEN state = 'WITHDRAWN' THEN "decidedById" IS NOT NULL AND "decidedById" = "madeById"
      WHEN state = 'DECLINED' OR "needsSecond" THEN
        "decidedById" IS NOT NULL AND "decidedById" <> "madeById" AND "decidedById" <> "userId"
      ELSE "decidedById" IS NULL
    END
  );

-- A pay line is never changed. Two things are written on it later, each once:
-- how a second admin decided on it, and the run that has it. It goes away only
-- with the whole organisation. That deletes the runs too, in an order nobody
-- should rely on, so a line's keys to its runs cascade; a run cannot be deleted
-- in any other way.
CREATE FUNCTION "pay_line_is_final"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1
      AND NOT EXISTS (SELECT 1 FROM "Organization" WHERE id = OLD."orgId") THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'a pay line cannot be removed' USING ERRCODE = '42501';
  END IF;
  IF ROW(NEW.id, NEW."orgId", NEW.kind, NEW."userId", NEW."userName", NEW."userEmail",
         NEW."amountCents", NEW.reason, NEW."projectId", NEW."projectName", NEW.day,
         NEW."requestKey", NEW."madeById", NEW."madeByName", NEW."createdAt",
         NEW."needsSecond", NEW."carriedFromRunId")
     IS DISTINCT FROM
     ROW(OLD.id, OLD."orgId", OLD.kind, OLD."userId", OLD."userName", OLD."userEmail",
         OLD."amountCents", OLD.reason, OLD."projectId", OLD."projectName", OLD.day,
         OLD."requestKey", OLD."madeById", OLD."madeByName", OLD."createdAt",
         OLD."needsSecond", OLD."carriedFromRunId")
  THEN
    RAISE EXCEPTION 'a pay line cannot be changed' USING ERRCODE = '42501';
  END IF;
  IF OLD.state <> 'WAITING'
     AND ROW(NEW.state, NEW."decidedById", NEW."decidedByName", NEW."decidedAt", NEW."payableAt")
         IS DISTINCT FROM
         ROW(OLD.state, OLD."decidedById", OLD."decidedByName", OLD."decidedAt", OLD."payableAt")
  THEN
    RAISE EXCEPTION 'a pay line that is decided cannot be changed' USING ERRCODE = '42501';
  END IF;
  IF OLD."payRunId" IS NOT NULL AND NEW."payRunId" IS DISTINCT FROM OLD."payRunId" THEN
    RAISE EXCEPTION 'a pay line in a closed run stays in it' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "PayLine_is_final"
BEFORE UPDATE OR DELETE ON "PayLine"
FOR EACH ROW EXECUTE FUNCTION "pay_line_is_final"();

CREATE TRIGGER "PayLine_no_truncate"
BEFORE TRUNCATE ON "PayLine"
FOR EACH STATEMENT EXECUTE FUNCTION "pay_run_no_truncate"();

-- What a decision pays is fixed when it is made; only the run is written later,
-- once. It goes away with its review, as work goes away with its task.
CREATE FUNCTION "review_pay_is_final"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'the pay for a review cannot be removed' USING ERRCODE = '42501';
  END IF;
  IF ROW(NEW.id, NEW."reviewId", NEW."projectId", NEW."userId", NEW."rateCents", NEW."payableAt")
     IS DISTINCT FROM
     ROW(OLD.id, OLD."reviewId", OLD."projectId", OLD."userId", OLD."rateCents", OLD."payableAt")
     OR (OLD."payRunId" IS NOT NULL AND NEW."payRunId" IS DISTINCT FROM OLD."payRunId")
  THEN
    RAISE EXCEPTION 'the pay for a review cannot be changed' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "ReviewPay_is_final"
BEFORE UPDATE OR DELETE ON "ReviewPay"
FOR EACH ROW EXECUTE FUNCTION "review_pay_is_final"();

-- The rule work has (Assignment_payable_not_in_closed_run), for both: nothing
-- becomes payable inside a closed period. The write takes the organisation's
-- pay run lock shared, which a close takes exclusively, so either it sees the
-- run and counts from now, or the close sees it and pays it.
CREATE FUNCTION "pay_not_in_closed_run"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  org TEXT;
BEGIN
  IF NEW."payableAt" IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."payableAt" IS NOT DISTINCT FROM OLD."payableAt" THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'PayLine' THEN
    org := NEW."orgId";
  ELSE
    SELECT p."orgId" INTO org FROM "Project" p WHERE p.id = NEW."projectId";
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtext('pay-run:' || org));
  IF EXISTS (
    SELECT 1 FROM "PayRun" r
    WHERE r."orgId" = org
      AND r."periodStart" <= NEW."payableAt" AND NEW."payableAt" < r."periodEnd"
  ) THEN
    NEW."payableAt" := clock_timestamp() AT TIME ZONE 'UTC';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "PayLine_payable_not_in_closed_run"
BEFORE INSERT OR UPDATE OF "payableAt" ON "PayLine"
FOR EACH ROW EXECUTE FUNCTION "pay_not_in_closed_run"();

CREATE TRIGGER "ReviewPay_payable_not_in_closed_run"
BEFORE INSERT ON "ReviewPay"
FOR EACH ROW EXECUTE FUNCTION "pay_not_in_closed_run"();
