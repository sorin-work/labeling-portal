-- CreateEnum
CREATE TYPE "WorkSignKind" AS ENUM ('LABELS', 'RUN', 'PACE', 'PAIR');

-- CreateEnum
CREATE TYPE "WorkSignState" AS ENUM ('OPEN', 'REVIEWS', 'ASIDE');

-- CreateTable
CREATE TABLE "WorkSign" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "kind" "WorkSignKind" NOT NULL,
    "userId" TEXT NOT NULL,
    "otherId" TEXT,
    "facts" JSONB NOT NULL,
    "taskIds" TEXT[],
    "tasks" INTEGER NOT NULL,
    "until" TIMESTAMP(3) NOT NULL,
    "state" "WorkSignState" NOT NULL DEFAULT 'OPEN',
    "openKey" TEXT,
    "foundAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    "decidedById" TEXT,
    "decidedByName" TEXT,
    "reason" TEXT,

    CONSTRAINT "WorkSign_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WorkSign_openKey_key" ON "WorkSign"("openKey");

-- CreateIndex
CREATE INDEX "WorkSign_projectId_state_idx" ON "WorkSign"("projectId", "state");

-- CreateIndex
CREATE INDEX "WorkSign_userId_idx" ON "WorkSign"("userId");

-- CreateIndex
CREATE INDEX "WorkSign_otherId_idx" ON "WorkSign"("otherId");

-- CreateIndex
CREATE INDEX "WorkSign_decidedById_idx" ON "WorkSign"("decidedById");

-- AddForeignKey
ALTER TABLE "WorkSign" ADD CONSTRAINT "WorkSign_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkSign" ADD CONSTRAINT "WorkSign_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkSign" ADD CONSTRAINT "WorkSign_otherId_fkey" FOREIGN KEY ("otherId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkSign" ADD CONSTRAINT "WorkSign_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

