-- What a token of the JSON API may do.
CREATE TYPE "ApiScope" AS ENUM ('READ', 'IMPORT', 'MANAGE');

ALTER TABLE "ApiToken" ADD COLUMN "scopes" "ApiScope"[] NOT NULL DEFAULT ARRAY['READ']::"ApiScope"[];

-- Tokens that exist keep exactly what they can do: every read there was, and
-- the import for those that may write. None of them gets MANAGE.
UPDATE "ApiToken" SET "scopes" = ARRAY['READ', 'IMPORT']::"ApiScope"[] WHERE NOT "readOnly";

-- The answer to a write with an Idempotency-Key, stored with the change it
-- answers, so that the same request sent again gets it and changes nothing.
CREATE TABLE "ApiAnswer" (
    "id" TEXT NOT NULL,
    "tokenId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "body" JSONB NOT NULL,
    "headers" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApiAnswer_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ApiAnswer_tokenId_key_key" ON "ApiAnswer"("tokenId", "key");
CREATE INDEX "ApiAnswer_createdAt_idx" ON "ApiAnswer"("createdAt");

ALTER TABLE "ApiAnswer" ADD CONSTRAINT "ApiAnswer_tokenId_fkey" FOREIGN KEY ("tokenId") REFERENCES "ApiToken"("id") ON DELETE CASCADE ON UPDATE CASCADE;
