-- CreateEnum
CREATE TYPE "LlmRunState" AS ENUM ('RUNNING', 'STOPPED', 'DONE', 'FAILED');

-- CreateEnum
CREATE TYPE "LlmSuggestionState" AS ENUM ('SUGGESTED', 'HELD_OUT', 'REJECTED', 'FAILED', 'DROPPED');

-- AlterTable
ALTER TABLE "LlmUsageDay" ADD COLUMN     "suggestCalls" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "suggestInputTokens" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "suggestOutputTokens" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "suggestionHeldOut" BOOLEAN;

-- CreateTable
CREATE TABLE "LlmSuggester" (
    "projectId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "guidance" TEXT NOT NULL DEFAULT '',
    "model" TEXT NOT NULL,
    "holdoutPercent" INTEGER NOT NULL DEFAULT 10,
    "dailyLimit" INTEGER NOT NULL DEFAULT 1000,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LlmSuggester_pkey" PRIMARY KEY ("projectId")
);

-- CreateTable
CREATE TABLE "LlmSuggestionRun" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "state" "LlmRunState" NOT NULL DEFAULT 'RUNNING',
    "stopReason" TEXT,
    "model" TEXT NOT NULL,
    "guidance" TEXT NOT NULL,
    "holdoutPercent" INTEGER NOT NULL,
    "tokenLimit" INTEGER NOT NULL,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "calls" INTEGER NOT NULL DEFAULT 0,
    "fruitless" INTEGER NOT NULL DEFAULT 0,
    "slice" INTEGER NOT NULL DEFAULT 1,
    "working" BOOLEAN NOT NULL DEFAULT true,
    "pausedAt" TIMESTAMP(3),
    "startedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "LlmSuggestionRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LlmSuggestionResult" (
    "runId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "state" "LlmSuggestionState" NOT NULL,
    "reason" TEXT,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LlmSuggestionResult_pkey" PRIMARY KEY ("runId","taskId")
);

-- CreateIndex
CREATE INDEX "LlmSuggestionRun_batchId_createdAt_idx" ON "LlmSuggestionRun"("batchId", "createdAt");

-- CreateIndex
CREATE INDEX "LlmSuggestionRun_projectId_createdAt_idx" ON "LlmSuggestionRun"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "LlmSuggestionResult_taskId_idx" ON "LlmSuggestionResult"("taskId");

-- AddForeignKey
ALTER TABLE "LlmSuggester" ADD CONSTRAINT "LlmSuggester_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LlmSuggestionRun" ADD CONSTRAINT "LlmSuggestionRun_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LlmSuggestionRun" ADD CONSTRAINT "LlmSuggestionRun_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "Batch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LlmSuggestionRun" ADD CONSTRAINT "LlmSuggestionRun_startedById_fkey" FOREIGN KEY ("startedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LlmSuggestionResult" ADD CONSTRAINT "LlmSuggestionResult_runId_fkey" FOREIGN KEY ("runId") REFERENCES "LlmSuggestionRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LlmSuggestionResult" ADD CONSTRAINT "LlmSuggestionResult_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

