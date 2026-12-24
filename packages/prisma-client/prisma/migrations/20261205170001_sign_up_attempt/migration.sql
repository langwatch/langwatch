-- IRREVERSIBLE: creates "SignUpAttempt". A rollback leaves it in place: the previous release
-- never reads it. It holds personal details (address, name), kept 90 days by organization's
-- sweep; dropping the table is an operator step confirmed in Ops. Organization module, ADR-223.
CREATE TABLE IF NOT EXISTS "SignUpAttempt" (
    "screeningId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "door" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "decidedBy" TEXT NOT NULL,
    "signalIds" TEXT[],
    "underReview" BOOLEAN NOT NULL DEFAULT false,
    "userId" TEXT,
    "announcement" TEXT,
    "review" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SignUpAttempt_pkey" PRIMARY KEY ("screeningId")
);

CREATE INDEX IF NOT EXISTS "SignUpAttempt_email_createdAt_idx" ON "SignUpAttempt"("email", "createdAt");
CREATE INDEX IF NOT EXISTS "SignUpAttempt_userId_idx" ON "SignUpAttempt"("userId");
CREATE INDEX IF NOT EXISTS "SignUpAttempt_createdAt_idx" ON "SignUpAttempt"("createdAt");
CREATE INDEX IF NOT EXISTS "SignUpAttempt_announcement_createdAt_idx" ON "SignUpAttempt"("announcement", "createdAt");
