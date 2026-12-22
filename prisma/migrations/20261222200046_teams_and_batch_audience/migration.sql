-- Teams of an organisation, tags on the people of a project, and on each batch
-- who it is for. Every batch there is stays for everyone, and the new columns
-- have constant defaults, so no table is rewritten.

-- CreateEnum
CREATE TYPE "BatchAudience" AS ENUM ('EVERYONE', 'CHOSEN');

-- AlterTable
ALTER TABLE "Batch" ADD COLUMN     "audience" "BatchAudience" NOT NULL DEFAULT 'EVERYONE',
ADD COLUMN     "audienceTags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "ProjectMember" ADD COLUMN     "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "Team" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Team_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamMember" (
    "teamId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamMember_pkey" PRIMARY KEY ("teamId","userId")
);

-- CreateTable
CREATE TABLE "BatchTeam" (
    "batchId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,

    CONSTRAINT "BatchTeam_pkey" PRIMARY KEY ("batchId","teamId")
);

-- CreateTable
CREATE TABLE "BatchPerson" (
    "batchId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "BatchPerson_pkey" PRIMARY KEY ("batchId","userId")
);

-- CreateIndex
CREATE UNIQUE INDEX "Team_orgId_name_key" ON "Team"("orgId", "name");

-- CreateIndex
CREATE INDEX "TeamMember_userId_idx" ON "TeamMember"("userId");

-- CreateIndex
CREATE INDEX "BatchTeam_teamId_idx" ON "BatchTeam"("teamId");

-- CreateIndex
CREATE INDEX "BatchPerson_userId_idx" ON "BatchPerson"("userId");

-- AddForeignKey
ALTER TABLE "Team" ADD CONSTRAINT "Team_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamMember" ADD CONSTRAINT "TeamMember_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamMember" ADD CONSTRAINT "TeamMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BatchTeam" ADD CONSTRAINT "BatchTeam_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "Batch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BatchTeam" ADD CONSTRAINT "BatchTeam_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BatchPerson" ADD CONSTRAINT "BatchPerson_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "Batch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BatchPerson" ADD CONSTRAINT "BatchPerson_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Whether a batch that is not for everyone is for this person: in one of its
-- teams, named on it, or on its project with one of its tags. `batchIsFor` in
-- app/models/audience.server.ts asks it, and only for such a batch. A function
-- and not three subqueries in the claim: those would be planned on every claim
-- of every project, also where no batch has an audience of its own.
CREATE FUNCTION batch_names_person(batch_id TEXT, person_id TEXT) RETURNS BOOLEAN
LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM "BatchTeam" bt JOIN "TeamMember" tm ON tm."teamId" = bt."teamId"
    WHERE bt."batchId" = batch_id AND tm."userId" = person_id
  ) OR EXISTS (
    SELECT 1 FROM "BatchPerson" bp WHERE bp."batchId" = batch_id AND bp."userId" = person_id
  ) OR EXISTS (
    SELECT 1 FROM "Batch" b JOIN "ProjectMember" pm ON pm."projectId" = b."projectId"
    WHERE b.id = batch_id AND pm."userId" = person_id AND pm.tags && b."audienceTags"
  );
END;
$$;
