-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "checks" JSONB NOT NULL DEFAULT '[]';

-- AlterTable
ALTER TABLE "Assignment" ADD COLUMN     "checkWarnings" JSONB;

-- CreateTable
CREATE TABLE "CheckFiring" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "checkId" TEXT NOT NULL,
    "rule" TEXT NOT NULL,
    "firedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ignoredAt" TIMESTAMP(3),

    CONSTRAINT "CheckFiring_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CheckFiring_projectId_idx" ON "CheckFiring"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "CheckFiring_assignmentId_checkId_key" ON "CheckFiring"("assignmentId", "checkId");

-- CreateIndex
CREATE INDEX "Assignment_projectId_userId_submittedAt_idx" ON "Assignment"("projectId", "userId", "submittedAt");

-- AddForeignKey
ALTER TABLE "CheckFiring" ADD CONSTRAINT "CheckFiring_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CheckFiring" ADD CONSTRAINT "CheckFiring_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "Assignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

