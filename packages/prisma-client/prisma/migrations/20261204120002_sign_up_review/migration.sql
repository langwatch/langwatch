-- IRREVERSIBLE: creates "SignUpReview". A rollback leaves it in place: the previous release never
-- reads it. Ids only, one row per account, kept for the account's life and deleted when the account
-- is erased; dropping the table is an operator step confirmed in Ops. Organization module, ADR-219.
CREATE TABLE IF NOT EXISTS "SignUpReview" (
    "userId" TEXT NOT NULL,
    "screeningId" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "underReview" BOOLEAN NOT NULL,
    "settledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SignUpReview_pkey" PRIMARY KEY ("userId")
);
