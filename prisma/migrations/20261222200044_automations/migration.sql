-- CreateEnum
CREATE TYPE "AutomationRunState" AS ENUM ('WAITING', 'DONE', 'NOT_MET', 'FAILED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "ProposalState" AS ENUM ('OPEN', 'ACCEPTED', 'DECLINED');

-- AlterEnum
ALTER TYPE "ReviewSample" ADD VALUE 'PERSON';

-- CreateTable
CREATE TABLE "Automation" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "conditions" JSONB NOT NULL DEFAULT '[]',
    "actions" JSONB NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "turnedOffAt" TIMESTAMP(3),
    "turnedOffWhy" TEXT,
    "requestKey" TEXT NOT NULL,
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Automation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationRun" (
    "id" TEXT NOT NULL,
    "automationId" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "facts" JSONB NOT NULL,
    "state" "AutomationRunState" NOT NULL DEFAULT 'WAITING',
    "results" JSONB NOT NULL DEFAULT '[]',
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "AutomationRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationMark" (
    "automationId" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "since" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AutomationMark_pkey" PRIMARY KEY ("automationId","subject")
);

-- CreateTable
CREATE TABLE "AutomationProposal" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "automationId" TEXT,
    "runId" TEXT,
    "automationName" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "facts" JSONB NOT NULL,
    "state" "ProposalState" NOT NULL DEFAULT 'OPEN',
    "openKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    "decidedById" TEXT,
    "decidedByName" TEXT,

    CONSTRAINT "AutomationProposal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnnotatorHold" (
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "reviewAllAt" TIMESTAMP(3),
    "offQueueAt" TIMESTAMP(3),

    CONSTRAINT "AnnotatorHold_pkey" PRIMARY KEY ("projectId","userId")
);

-- CreateIndex
CREATE INDEX "Automation_projectId_trigger_idx" ON "Automation"("projectId", "trigger");

-- CreateIndex
CREATE INDEX "Automation_createdById_idx" ON "Automation"("createdById");

-- CreateIndex
CREATE UNIQUE INDEX "Automation_projectId_requestKey_key" ON "Automation"("projectId", "requestKey");

-- CreateIndex
CREATE INDEX "AutomationRun_automationId_createdAt_idx" ON "AutomationRun"("automationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AutomationRun_automationId_eventKey_key" ON "AutomationRun"("automationId", "eventKey");

-- CreateIndex
CREATE UNIQUE INDEX "AutomationProposal_openKey_key" ON "AutomationProposal"("openKey");

-- CreateIndex
CREATE INDEX "AutomationProposal_projectId_state_idx" ON "AutomationProposal"("projectId", "state");

-- CreateIndex
CREATE INDEX "AutomationProposal_automationId_idx" ON "AutomationProposal"("automationId");

-- CreateIndex
CREATE INDEX "AutomationProposal_runId_idx" ON "AutomationProposal"("runId");

-- CreateIndex
CREATE INDEX "AutomationProposal_userId_idx" ON "AutomationProposal"("userId");

-- CreateIndex
CREATE INDEX "AutomationProposal_decidedById_idx" ON "AutomationProposal"("decidedById");

-- CreateIndex
CREATE INDEX "AnnotatorHold_userId_idx" ON "AnnotatorHold"("userId");

-- AddForeignKey
ALTER TABLE "Automation" ADD CONSTRAINT "Automation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Automation" ADD CONSTRAINT "Automation_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_automationId_fkey" FOREIGN KEY ("automationId") REFERENCES "Automation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationMark" ADD CONSTRAINT "AutomationMark_automationId_fkey" FOREIGN KEY ("automationId") REFERENCES "Automation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationProposal" ADD CONSTRAINT "AutomationProposal_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationProposal" ADD CONSTRAINT "AutomationProposal_automationId_fkey" FOREIGN KEY ("automationId") REFERENCES "Automation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationProposal" ADD CONSTRAINT "AutomationProposal_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AutomationRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationProposal" ADD CONSTRAINT "AutomationProposal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationProposal" ADD CONSTRAINT "AutomationProposal_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnnotatorHold" ADD CONSTRAINT "AnnotatorHold_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnnotatorHold" ADD CONSTRAINT "AnnotatorHold_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

