-- IRREVERSIBLE: creates "SignUpCard". A rollback leaves it in place: the previous release never
-- reads it, never erases it and never sweeps it, so a revert must delete its rows (ADR-228 Gates).
-- It holds personal details (address, company names), swept at 90 days by organization.
-- Organization module, ADR-228.
CREATE TABLE IF NOT EXISTS "SignUpCard" (
    "cardKey" TEXT NOT NULL,
    "inbox" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "details" JSONB NOT NULL DEFAULT '{}',
    "state" JSONB,
    "verdict" TEXT,
    "announcement" TEXT,
    "userIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "postedLineKeys" TEXT[],
    "scrubbedLineKeys" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "scrubs" INTEGER NOT NULL DEFAULT 0,
    "pendingLineKey" TEXT,
    "slackChannel" TEXT,
    "slackTs" TEXT,
    "erasedAt" TIMESTAMP(3),
    "announcedAt" TIMESTAMP(3),
    "unsent" JSONB,
    "erasedPost" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SignUpCard_pkey" PRIMARY KEY ("cardKey")
);

CREATE UNIQUE INDEX IF NOT EXISTS "SignUpCard_inbox_key" ON "SignUpCard"("inbox");
CREATE INDEX IF NOT EXISTS "SignUpCard_userIds_idx" ON "SignUpCard" USING GIN ("userIds");
CREATE INDEX IF NOT EXISTS "SignUpCard_announcement_createdAt_idx" ON "SignUpCard"("announcement", "createdAt");
CREATE INDEX IF NOT EXISTS "SignUpCard_createdAt_idx" ON "SignUpCard"("createdAt");
CREATE INDEX IF NOT EXISTS "SignUpCard_announcedAt_idx" ON "SignUpCard"("announcedAt");
