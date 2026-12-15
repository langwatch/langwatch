-- IRREVERSIBLE: creates "PlusAddressDomain". A rollback leaves it in place: the previous release
-- never reads it, and it holds the domains operators allowed. Dropping it is an operator step
-- confirmed in Ops. Organization module, ADR-221. Seeds langwatch.ai with the table.
CREATE TABLE IF NOT EXISTS "PlusAddressDomain" (
    "id" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "reason" TEXT,
    "allowedById" TEXT,
    "via" TEXT NOT NULL DEFAULT 'ops',
    "staffAccessRequestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PlusAddressDomain_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PlusAddressDomain_domain_key" ON "PlusAddressDomain"("domain");
CREATE INDEX IF NOT EXISTS "PlusAddressDomain_createdAt_idx" ON "PlusAddressDomain"("createdAt");

INSERT INTO "PlusAddressDomain" ("id", "domain", "reason", "via")
VALUES ('plusaddressdomain_seed_langwatch_ai', 'langwatch.ai', 'LangWatch team addresses', 'seed')
ON CONFLICT ("domain") DO NOTHING;
