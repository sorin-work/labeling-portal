-- CreateEnum
CREATE TYPE "DatasetState" AS ENUM ('MAKING', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "DatasetVersion" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "projectName" TEXT NOT NULL,
    "query" TEXT NOT NULL DEFAULT '',
    "filter" TEXT NOT NULL DEFAULT '',
    "schema" JSONB NOT NULL,
    "shares" JSONB NOT NULL,
    "state" "DatasetState" NOT NULL DEFAULT 'MAKING',
    "total" INTEGER NOT NULL DEFAULT 0,
    "done" INTEGER NOT NULL DEFAULT 0,
    "takenAt" TIMESTAMP(3),
    "error" TEXT,
    "requestKey" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),
    "deletedByName" TEXT,

    CONSTRAINT "DatasetVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DatasetItem" (
    "versionId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "taskId" TEXT NOT NULL,
    "point" SMALLINT NOT NULL,
    "resultId" UUID,

    CONSTRAINT "DatasetItem_pkey" PRIMARY KEY ("versionId","position","taskId")
);

-- CreateTable
CREATE TABLE "DatasetResult" (
    "id" UUID NOT NULL,
    "taskId" TEXT NOT NULL,
    "batch" TEXT NOT NULL,
    "labelKey" UUID,
    "consensusKey" UUID,
    "consensusSource" TEXT,
    "agreement" DOUBLE PRECISION,
    "suggestionKey" UUID,
    "suggestionSource" TEXT,
    "annotations" JSONB NOT NULL,

    CONSTRAINT "DatasetResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DatasetAnswer" (
    "projectId" TEXT NOT NULL,
    "key" UUID NOT NULL,
    "answer" JSONB NOT NULL,

    CONSTRAINT "DatasetAnswer_pkey" PRIMARY KEY ("projectId","key")
);

-- CreateIndex
CREATE UNIQUE INDEX "DatasetVersion_projectId_number_key" ON "DatasetVersion"("projectId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "DatasetVersion_projectId_requestKey_key" ON "DatasetVersion"("projectId", "requestKey");

-- CreateIndex
CREATE INDEX "DatasetItem_resultId_versionId_idx" ON "DatasetItem"("resultId", "versionId");

-- CreateIndex
CREATE INDEX "DatasetResult_taskId_idx" ON "DatasetResult"("taskId");

-- AddForeignKey
ALTER TABLE "DatasetVersion" ADD CONSTRAINT "DatasetVersion_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DatasetItem" ADD CONSTRAINT "DatasetItem_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "DatasetVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DatasetItem" ADD CONSTRAINT "DatasetItem_resultId_fkey" FOREIGN KEY ("resultId") REFERENCES "DatasetResult"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DatasetResult" ADD CONSTRAINT "DatasetResult_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DatasetAnswer" ADD CONSTRAINT "DatasetAnswer_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A version that is ready never changes: not its contents, whatever happens to
-- the tasks later, and of the version itself only the name, the note and the
-- mark of its removal. The one change of an item that is let through is the
-- cascade of a deleted task, which empties its result and leaves the gap. It is
-- told by running nested, as for the audit trail.
CREATE FUNCTION "dataset_item_is_final"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() > 1 AND NEW."resultId" IS NULL
    AND (NEW."versionId", NEW.position, NEW."taskId", NEW.point)
      = (OLD."versionId", OLD.position, OLD."taskId", OLD.point) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'a version of a dataset cannot be changed' USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER "DatasetItem_is_final"
BEFORE UPDATE ON "DatasetItem"
FOR EACH ROW EXECUTE FUNCTION "dataset_item_is_final"();

CREATE FUNCTION "dataset_content_is_final"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'a version of a dataset cannot be changed' USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER "DatasetResult_is_final"
BEFORE UPDATE ON "DatasetResult"
FOR EACH ROW EXECUTE FUNCTION "dataset_content_is_final"();

CREATE TRIGGER "DatasetAnswer_is_final"
BEFORE UPDATE ON "DatasetAnswer"
FOR EACH ROW EXECUTE FUNCTION "dataset_content_is_final"();

CREATE FUNCTION "dataset_version_is_final"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state = 'READY' AND
    (to_jsonb(NEW) - ARRAY['name', 'note', 'deletedAt', 'deletedByName'])
      IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['name', 'note', 'deletedAt', 'deletedByName']) THEN
    RAISE EXCEPTION 'a version of a dataset cannot be changed' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "DatasetVersion_is_final"
BEFORE UPDATE ON "DatasetVersion"
FOR EACH ROW EXECUTE FUNCTION "dataset_version_is_final"();
