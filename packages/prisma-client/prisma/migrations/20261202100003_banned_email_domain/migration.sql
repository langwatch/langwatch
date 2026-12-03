-- IRREVERSIBLE: creates "BannedEmailDomain". A rollback leaves it in place: the previous release
-- never reads it, and it holds the bans operators made. Dropping it is an operator step confirmed
-- in Ops. Organization module, ADR-210.
CREATE TABLE IF NOT EXISTS "BannedEmailDomain" (
    "id" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "reason" TEXT,
    "bannedById" TEXT NOT NULL,
    "via" TEXT NOT NULL DEFAULT 'ops',
    "staffAccessRequestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BannedEmailDomain_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "BannedEmailDomain_domain_key" ON "BannedEmailDomain"("domain");
CREATE INDEX IF NOT EXISTS "BannedEmailDomain_createdAt_idx" ON "BannedEmailDomain"("createdAt");
