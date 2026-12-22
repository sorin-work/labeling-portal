-- AlterTable
ALTER TABLE "Assignment" ADD COLUMN     "instructionsAtClaim" INTEGER,
ADD COLUMN     "instructionsAtHandIn" INTEGER;

-- CreateTable
CREATE TABLE "InstructionVersion" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "mustConfirm" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InstructionVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InstructionRead" (
    "id" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InstructionRead_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InstructionVersion_projectId_number_key" ON "InstructionVersion"("projectId", "number");

-- CreateIndex
CREATE INDEX "InstructionRead_userId_idx" ON "InstructionRead"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "InstructionRead_versionId_userId_key" ON "InstructionRead"("versionId", "userId");

-- AddForeignKey
ALTER TABLE "InstructionVersion" ADD CONSTRAINT "InstructionVersion_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InstructionVersion" ADD CONSTRAINT "InstructionVersion_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InstructionRead" ADD CONSTRAINT "InstructionRead_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "InstructionVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InstructionRead" ADD CONSTRAINT "InstructionRead_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Every project starts with version 1: the text it has now, dated when that text
-- was last changed. Nobody is named, since who wrote it was never kept. Work
-- that exists keeps no version: under which text it was made is not known.
INSERT INTO "InstructionVersion" ("id", "projectId", "number", "text", "createdAt")
SELECT gen_random_uuid()::text, p."id", 1, p."instructions",
       COALESCE(p."instructionsUpdatedAt", p."createdAt")
FROM "Project" p;
