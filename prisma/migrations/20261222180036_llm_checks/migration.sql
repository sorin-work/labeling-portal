-- CreateEnum
CREATE TYPE "LlmFailAction" AS ENUM ('SHOW', 'SPOT_CHECK');

-- CreateEnum
CREATE TYPE "LlmCheckState" AS ENUM ('WAITING', 'DONE', 'FAILED', 'SKIPPED', 'DROPPED');

-- CreateTable
CREATE TABLE "LlmCheck" (
    "projectId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "rules" JSONB NOT NULL,
    "model" TEXT NOT NULL,
    "samplePercent" INTEGER NOT NULL DEFAULT 100,
    "onFail" "LlmFailAction" NOT NULL DEFAULT 'SHOW',
    "dailyLimit" INTEGER NOT NULL DEFAULT 200,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LlmCheck_pkey" PRIMARY KEY ("projectId")
);

-- CreateTable
CREATE TABLE "LlmCheckResult" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL,
    "trialId" TEXT,
    "state" "LlmCheckState" NOT NULL DEFAULT 'WAITING',
    "error" TEXT,
    "verdicts" JSONB,
    "flagged" BOOLEAN NOT NULL DEFAULT false,
    "model" TEXT,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "LlmCheckResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LlmTrial" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "rules" JSONB NOT NULL,
    "model" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LlmTrial_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LlmUsageDay" (
    "projectId" TEXT NOT NULL,
    "day" TIMESTAMP(3) NOT NULL,
    "calls" INTEGER NOT NULL DEFAULT 0,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "LlmUsageDay_pkey" PRIMARY KEY ("projectId","day")
);

-- CreateIndex
CREATE INDEX "LlmCheckResult_assignmentId_submittedAt_idx" ON "LlmCheckResult"("assignmentId", "submittedAt");

-- CreateIndex
CREATE INDEX "LlmCheckResult_projectId_flagged_idx" ON "LlmCheckResult"("projectId", "flagged");

-- CreateIndex
CREATE INDEX "LlmCheckResult_projectId_trialId_createdAt_idx" ON "LlmCheckResult"("projectId", "trialId", "createdAt");

-- CreateIndex
CREATE INDEX "LlmCheckResult_trialId_idx" ON "LlmCheckResult"("trialId");

-- CreateIndex
CREATE INDEX "LlmTrial_projectId_idx" ON "LlmTrial"("projectId");

-- AddForeignKey
ALTER TABLE "LlmCheck" ADD CONSTRAINT "LlmCheck_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LlmCheckResult" ADD CONSTRAINT "LlmCheckResult_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LlmCheckResult" ADD CONSTRAINT "LlmCheckResult_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "Assignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LlmCheckResult" ADD CONSTRAINT "LlmCheckResult_trialId_fkey" FOREIGN KEY ("trialId") REFERENCES "LlmTrial"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LlmTrial" ADD CONSTRAINT "LlmTrial_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LlmUsageDay" ADD CONSTRAINT "LlmUsageDay_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

