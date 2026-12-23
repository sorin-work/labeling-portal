-- AlterEnum
ALTER TYPE "ImportFormat" ADD VALUE 'TASKS';

-- CreateEnum
CREATE TYPE "ModelRunScope" AS ENUM ('PROJECT', 'BATCH', 'VERSION');

-- CreateEnum
CREATE TYPE "ModelRunState" AS ENUM ('READING', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "ModelRun" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "scope" "ModelRunScope" NOT NULL,
    "batchId" TEXT,
    "batchName" TEXT,
    "versionId" TEXT,
    "state" "ModelRunState" NOT NULL DEFAULT 'READING',
    "error" TEXT,
    "fileName" TEXT NOT NULL,
    "lines" INTEGER NOT NULL DEFAULT 0,
    "done" INTEGER NOT NULL DEFAULT 0,
    "taken" INTEGER NOT NULL DEFAULT 0,
    "refused" JSONB NOT NULL DEFAULT '{}',
    "problems" JSONB NOT NULL DEFAULT '[]',
    "requestKey" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ModelRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ModelRunFile" (
    "runId" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,

    CONSTRAINT "ModelRunFile_pkey" PRIMARY KEY ("runId")
);

-- CreateTable
CREATE TABLE "ModelAnswer" (
    "runId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "answer" JSONB NOT NULL,
    "seen" TEXT,
    "truth" TEXT,
    "score" DOUBLE PRECISION,
    "agreed" BOOLEAN NOT NULL DEFAULT false,
    "cells" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "ModelAnswer_pkey" PRIMARY KEY ("runId","taskId")
);

-- CreateIndex
CREATE INDEX "ModelRun_batchId_idx" ON "ModelRun"("batchId");

-- CreateIndex
CREATE INDEX "ModelRun_versionId_idx" ON "ModelRun"("versionId");

-- CreateIndex
CREATE UNIQUE INDEX "ModelRun_projectId_name_key" ON "ModelRun"("projectId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "ModelRun_projectId_requestKey_key" ON "ModelRun"("projectId", "requestKey");

-- CreateIndex
CREATE INDEX "ModelAnswer_taskId_idx" ON "ModelAnswer"("taskId");

-- AddForeignKey
ALTER TABLE "ModelRun" ADD CONSTRAINT "ModelRun_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModelRun" ADD CONSTRAINT "ModelRun_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "Batch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModelRun" ADD CONSTRAINT "ModelRun_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "DatasetVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModelRunFile" ADD CONSTRAINT "ModelRunFile_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ModelRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModelAnswer" ADD CONSTRAINT "ModelAnswer_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ModelRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModelAnswer" ADD CONSTRAINT "ModelAnswer_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

