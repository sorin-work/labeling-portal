-- CreateEnum
CREATE TYPE "WorkLayout" AS ENUM ('STANDARD', 'FOCUS', 'SPLIT', 'WIDE');

-- CreateEnum
CREATE TYPE "TextSize" AS ENUM ('NORMAL', 'LARGE', 'LARGEST');

-- CreateEnum
CREATE TYPE "Density" AS ENUM ('COMPACT', 'COMFORTABLE', 'SPACIOUS');

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "workLayout" "WorkLayout" NOT NULL DEFAULT 'STANDARD',
ADD COLUMN     "workLayoutLocked" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "LayoutChoice" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" "TaskKind" NOT NULL,
    "layout" "WorkLayout",
    "textSize" "TextSize" NOT NULL DEFAULT 'NORMAL',
    "density" "Density" NOT NULL DEFAULT 'COMFORTABLE',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LayoutChoice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LayoutChoice_userId_kind_key" ON "LayoutChoice"("userId", "kind");

-- AddForeignKey
ALTER TABLE "LayoutChoice" ADD CONSTRAINT "LayoutChoice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
