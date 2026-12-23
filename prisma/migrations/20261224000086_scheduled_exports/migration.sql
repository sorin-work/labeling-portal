-- CreateEnum
CREATE TYPE "ExportRunState" AS ENUM ('WAITING', 'RUNNING', 'DONE', 'FAILED');

-- CreateTable
CREATE TABLE "ExportSchedule" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "settings" JSONB NOT NULL,
    "days" TEXT NOT NULL,
    "dayOfMonth" INTEGER NOT NULL DEFAULT 1,
    "hour" INTEGER NOT NULL DEFAULT 0,
    "keepDays" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "nextAt" TIMESTAMP(3),
    "failures" INTEGER NOT NULL DEFAULT 0,
    "round" INTEGER NOT NULL DEFAULT 0,
    "requestKey" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExportSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExportRun" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "scheduleId" TEXT,
    "eventKey" TEXT NOT NULL,
    "cause" TEXT NOT NULL,
    "causeName" TEXT,
    "settings" JSONB NOT NULL,
    "key" TEXT NOT NULL,
    "state" "ExportRunState" NOT NULL DEFAULT 'WAITING',
    "bytes" BIGINT,
    "tasks" INTEGER,
    "takenBack" INTEGER,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "takenAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "ExportRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExportSent" (
    "scheduleId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "externalId" TEXT,
    "mark" TEXT NOT NULL,

    CONSTRAINT "ExportSent_pkey" PRIMARY KEY ("scheduleId","taskId")
);

-- CreateIndex
CREATE INDEX "ExportSchedule_enabled_nextAt_idx" ON "ExportSchedule"("enabled", "nextAt");

-- CreateIndex
CREATE UNIQUE INDEX "ExportSchedule_projectId_requestKey_key" ON "ExportSchedule"("projectId", "requestKey");

-- CreateIndex
CREATE UNIQUE INDEX "ExportRun_key_key" ON "ExportRun"("key");

-- CreateIndex
CREATE INDEX "ExportRun_projectId_idx" ON "ExportRun"("projectId");

-- CreateIndex
CREATE INDEX "ExportRun_scheduleId_createdAt_idx" ON "ExportRun"("scheduleId", "createdAt");

-- CreateIndex
CREATE INDEX "ExportRun_state_idx" ON "ExportRun"("state");

-- CreateIndex
CREATE UNIQUE INDEX "ExportRun_scheduleId_eventKey_key" ON "ExportRun"("scheduleId", "eventKey");

-- AddForeignKey
ALTER TABLE "ExportSchedule" ADD CONSTRAINT "ExportSchedule_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExportRun" ADD CONSTRAINT "ExportRun_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExportRun" ADD CONSTRAINT "ExportRun_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "ExportSchedule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExportSent" ADD CONSTRAINT "ExportSent_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "ExportSchedule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

