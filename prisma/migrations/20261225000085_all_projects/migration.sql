-- What the page over all projects filters and groups by: the client of a
-- project in a manager's own words, and labels of one's own.
ALTER TABLE "Project" ADD COLUMN "clientName" TEXT NOT NULL DEFAULT '',
ADD COLUMN "ownLabels" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- The columns somebody chose there; empty for the usual ones.
ALTER TABLE "Membership" ADD COLUMN "numbersColumns" TEXT[] DEFAULT ARRAY[]::TEXT[];
