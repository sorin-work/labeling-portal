-- CreateEnum
CREATE TYPE "ClientAliasKind" AS ENUM ('ANNOTATOR', 'REVIEWER');

-- CreateEnum
CREATE TYPE "ClientDecision" AS ENUM ('ACCEPTED', 'SENT_BACK');

-- CreateEnum
CREATE TYPE "ClientOutcome" AS ENUM ('KEPT', 'CORRECTED');

-- AlterTable
ALTER TABLE "Batch" ADD COLUMN     "clientDecision" "ClientDecision",
ADD COLUMN     "clientRound" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Comment" ADD COLUMN     "byClient" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "CommentThread" ADD COLUMN     "clientSeesAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "clientsMayExport" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "QualityAudit" ADD COLUMN     "clientSeesAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ProjectClient" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectClient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientAlias" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT,
    "kind" "ClientAliasKind" NOT NULL,
    "number" INTEGER NOT NULL,

    CONSTRAINT "ClientAlias_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientVerdict" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "round" INTEGER NOT NULL,
    "decision" "ClientDecision" NOT NULL,
    "comment" TEXT NOT NULL DEFAULT '',
    "tasks" INTEGER NOT NULL,
    "decidedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientVerdict_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientReturn" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "markedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "verdictId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" TEXT,
    "outcome" "ClientOutcome",
    "reply" TEXT NOT NULL DEFAULT '',
    "before" JSONB,
    "after" JSONB,

    CONSTRAINT "ClientReturn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientChange" (
    "id" TEXT NOT NULL,
    "verdictId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "before" JSONB,
    "changedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProjectClient_userId_idx" ON "ProjectClient"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectClient_projectId_userId_key" ON "ProjectClient"("projectId", "userId");

-- CreateIndex
CREATE INDEX "ClientAlias_userId_idx" ON "ClientAlias"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientAlias_projectId_kind_number_key" ON "ClientAlias"("projectId", "kind", "number");

-- CreateIndex
CREATE UNIQUE INDEX "ClientAlias_projectId_kind_userId_key" ON "ClientAlias"("projectId", "kind", "userId");

-- CreateIndex
CREATE INDEX "ClientVerdict_projectId_idx" ON "ClientVerdict"("projectId");

-- CreateIndex
CREATE INDEX "ClientVerdict_decidedById_idx" ON "ClientVerdict"("decidedById");

-- CreateIndex
CREATE UNIQUE INDEX "ClientVerdict_batchId_round_key" ON "ClientVerdict"("batchId", "round");

-- CreateIndex
CREATE INDEX "ClientReturn_projectId_resolvedAt_idx" ON "ClientReturn"("projectId", "resolvedAt");

-- CreateIndex
CREATE INDEX "ClientReturn_batchId_resolvedAt_idx" ON "ClientReturn"("batchId", "resolvedAt");

-- CreateIndex
CREATE INDEX "ClientReturn_taskId_idx" ON "ClientReturn"("taskId");

-- CreateIndex
CREATE INDEX "ClientReturn_verdictId_idx" ON "ClientReturn"("verdictId");

-- CreateIndex
CREATE INDEX "ClientReturn_markedById_idx" ON "ClientReturn"("markedById");

-- CreateIndex
CREATE INDEX "ClientReturn_resolvedById_idx" ON "ClientReturn"("resolvedById");

-- CreateIndex
CREATE INDEX "ClientChange_taskId_idx" ON "ClientChange"("taskId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientChange_verdictId_taskId_key" ON "ClientChange"("verdictId", "taskId");

-- CreateIndex: a task is marked or sent back once at a time
CREATE UNIQUE INDEX "ClientReturn_one_open_key" ON "ClientReturn"("taskId") WHERE "resolvedAt" IS NULL;

-- AddForeignKey
ALTER TABLE "ProjectClient" ADD CONSTRAINT "ProjectClient_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectClient" ADD CONSTRAINT "ProjectClient_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientAlias" ADD CONSTRAINT "ClientAlias_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientAlias" ADD CONSTRAINT "ClientAlias_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientVerdict" ADD CONSTRAINT "ClientVerdict_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientVerdict" ADD CONSTRAINT "ClientVerdict_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "Batch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientVerdict" ADD CONSTRAINT "ClientVerdict_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientReturn" ADD CONSTRAINT "ClientReturn_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientReturn" ADD CONSTRAINT "ClientReturn_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "Batch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientReturn" ADD CONSTRAINT "ClientReturn_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientReturn" ADD CONSTRAINT "ClientReturn_markedById_fkey" FOREIGN KEY ("markedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientReturn" ADD CONSTRAINT "ClientReturn_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientReturn" ADD CONSTRAINT "ClientReturn_verdictId_fkey" FOREIGN KEY ("verdictId") REFERENCES "ClientVerdict"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientChange" ADD CONSTRAINT "ClientChange_verdictId_fkey" FOREIGN KEY ("verdictId") REFERENCES "ClientVerdict"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientChange" ADD CONSTRAINT "ClientChange_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

