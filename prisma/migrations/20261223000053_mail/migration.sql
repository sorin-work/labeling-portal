-- Mail: links that set a password (only their hashes), the notices that wait
-- for a mail, what each person wants by mail and the hour of the daily one. The
-- new columns have constant defaults, so no table is rewritten.

-- CreateEnum
CREATE TYPE "MailPurpose" AS ENUM ('INVITE', 'RESET');

-- CreateEnum
CREATE TYPE "MailWhen" AS ENUM ('NOW', 'DAILY');

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "mailHour" INTEGER NOT NULL DEFAULT 6;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "invitePending" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "mailChoices" JSONB NOT NULL DEFAULT '{}';

-- CreateTable
CREATE TABLE "MailToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "purpose" "MailPurpose" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "sessionVersion" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MailNotice" (
    "id" TEXT NOT NULL,
    "notificationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "when" "MailWhen" NOT NULL,
    "jobId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailNotice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MailToken_tokenHash_key" ON "MailToken"("tokenHash");

-- CreateIndex
CREATE INDEX "MailToken_userId_idx" ON "MailToken"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "MailNotice_notificationId_key" ON "MailNotice"("notificationId");

-- CreateIndex
CREATE INDEX "MailNotice_orgId_when_userId_idx" ON "MailNotice"("orgId", "when", "userId");

-- CreateIndex
CREATE INDEX "MailNotice_userId_idx" ON "MailNotice"("userId");

-- CreateIndex
CREATE INDEX "MailNotice_jobId_idx" ON "MailNotice"("jobId");

-- AddForeignKey
ALTER TABLE "MailToken" ADD CONSTRAINT "MailToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailNotice" ADD CONSTRAINT "MailNotice_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "Notification"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailNotice" ADD CONSTRAINT "MailNotice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailNotice" ADD CONSTRAINT "MailNotice_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

