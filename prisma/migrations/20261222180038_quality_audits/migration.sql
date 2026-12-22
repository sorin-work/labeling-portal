-- CreateEnum
CREATE TYPE "QualityVerdict" AS ENUM ('RIGHT', 'WRONG');

-- CreateTable
CREATE TABLE "QualityAudit" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "scope" JSONB NOT NULL,
    "schema" JSONB NOT NULL,
    "seed" TEXT NOT NULL,
    "population" INTEGER NOT NULL,
    "requestedSize" INTEGER NOT NULL,
    "requestKey" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "closedByName" TEXT,

    CONSTRAINT "QualityAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QualityAuditor" (
    "id" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QualityAuditor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QualityAuditItem" (
    "id" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "answer" JSONB NOT NULL,
    "reviewStatus" "ReviewStatus" NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "reviewerId" TEXT,
    "verdict" "QualityVerdict",
    "findings" JSONB NOT NULL DEFAULT '[]',
    "note" TEXT NOT NULL DEFAULT '',
    "auditedById" TEXT,
    "auditedAt" TIMESTAMP(3),
    "revision" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "QualityAuditItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "QualityAudit_projectId_createdAt_idx" ON "QualityAudit"("projectId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "QualityAudit_projectId_requestKey_key" ON "QualityAudit"("projectId", "requestKey");

-- CreateIndex
CREATE INDEX "QualityAuditor_userId_idx" ON "QualityAuditor"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "QualityAuditor_auditId_userId_key" ON "QualityAuditor"("auditId", "userId");

-- CreateIndex
CREATE INDEX "QualityAuditItem_assignmentId_idx" ON "QualityAuditItem"("assignmentId");

-- CreateIndex
CREATE INDEX "QualityAuditItem_auditedById_idx" ON "QualityAuditItem"("auditedById");

-- CreateIndex
CREATE INDEX "QualityAuditItem_reviewerId_idx" ON "QualityAuditItem"("reviewerId");

-- CreateIndex
CREATE UNIQUE INDEX "QualityAuditItem_auditId_position_key" ON "QualityAuditItem"("auditId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "QualityAuditItem_auditId_assignmentId_key" ON "QualityAuditItem"("auditId", "assignmentId");

-- AddForeignKey
ALTER TABLE "QualityAudit" ADD CONSTRAINT "QualityAudit_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QualityAuditor" ADD CONSTRAINT "QualityAuditor_auditId_fkey" FOREIGN KEY ("auditId") REFERENCES "QualityAudit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QualityAuditor" ADD CONSTRAINT "QualityAuditor_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QualityAuditItem" ADD CONSTRAINT "QualityAuditItem_auditId_fkey" FOREIGN KEY ("auditId") REFERENCES "QualityAudit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QualityAuditItem" ADD CONSTRAINT "QualityAuditItem_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "Assignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QualityAuditItem" ADD CONSTRAINT "QualityAuditItem_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QualityAuditItem" ADD CONSTRAINT "QualityAuditItem_auditedById_fkey" FOREIGN KEY ("auditedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

