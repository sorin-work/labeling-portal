-- CreateTable
CREATE TABLE "DemoOrganization" (
    "orgId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readyAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),

    CONSTRAINT "DemoOrganization_pkey" PRIMARY KEY ("orgId")
);

-- CreateIndex
CREATE INDEX "DemoOrganization_startedAt_readyAt_idx" ON "DemoOrganization"("startedAt", "readyAt");

-- AddForeignKey
ALTER TABLE "DemoOrganization" ADD CONSTRAINT "DemoOrganization_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- What has this row is deleted with everything in it, so it can only be given
-- to an organisation that is still empty, and never be moved to another one.
CREATE FUNCTION "demo_organization_is_new"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."orgId" = OLD."orgId" THEN
      RETURN NEW;
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM "Membership" WHERE "orgId" = NEW."orgId")
    AND NOT EXISTS (SELECT 1 FROM "Project" WHERE "orgId" = NEW."orgId")
    AND NOT EXISTS (SELECT 1 FROM "PayRun" WHERE "orgId" = NEW."orgId") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'an organisation that is in use cannot become a demo' USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER "DemoOrganization_is_new"
BEFORE INSERT OR UPDATE ON "DemoOrganization"
FOR EACH ROW EXECUTE FUNCTION "demo_organization_is_new"();

-- A closed pay run stays what it was. Its lines held up the deletion of the
-- whole organisation, by an error in this function: it asked a line for the
-- "orgId" that only a run has. For a normal organisation that is still
-- refused, now in words. The lines of a run in a demo organisation can be
-- deleted, which its removal does first; the runs then go with the
-- organisation as they always could.
CREATE OR REPLACE FUNCTION "pay_run_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF TG_TABLE_NAME = 'PayRun' THEN
      IF pg_trigger_depth() > 1
        AND NOT EXISTS (SELECT 1 FROM "Organization" WHERE id = OLD."orgId") THEN
        RETURN OLD;
      END IF;
    ELSIF EXISTS (
      SELECT 1 FROM "PayRun" r
      JOIN "DemoOrganization" d ON d."orgId" = r."orgId"
      WHERE r.id = OLD."payRunId"
    ) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'a closed pay run cannot be changed' USING ERRCODE = '42501';
END;
$$;
