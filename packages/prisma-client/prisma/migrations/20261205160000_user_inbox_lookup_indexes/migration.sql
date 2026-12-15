-- Backs UserApi.findInboxHolders (ADR-221), which every sign-up asks. Without these, the lookup
-- scans every "User" row. The first index serves the exact address and the "name+" prefix
-- range (text_pattern_ops compares bytes, so the range needs no collation); the second serves
-- the Gmail form (dots and the +tag dropped) on gmail.com and googlemail.com only.
--
-- A deployment with real traffic should build both ahead of the release, outside Prisma's
-- transaction, where CONCURRENTLY can run:
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "User_email_inbox_idx"
--     ON "User" (lower(btrim("email")) text_pattern_ops);
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "User_email_gmail_inbox_idx"
--     ON "User" (replace(split_part(split_part(lower(btrim("email")), '@', 1), '+', 1), '.', ''))
--     WHERE split_part(lower(btrim("email")), '@', 2) IN ('gmail.com', 'googlemail.com');
-- and these statements then become no-ops. A CONCURRENTLY build that fails leaves an invalid
-- index under that name, which IF NOT EXISTS skips: check
--   SELECT indisvalid FROM pg_index WHERE indexrelid = '"User_email_inbox_idx"'::regclass;
-- (and the same for "User_email_gmail_inbox_idx") and DROP INDEX CONCURRENTLY before retrying.
--
-- LOCKING NOTE: left alone, each plain build takes a SHARE lock on "User" for its length:
-- reads keep working, account writes wait. Plan the prebuild above for any install with real
-- traffic. It is not mandatory because requiring it would fail this migration on a fresh install.
CREATE INDEX IF NOT EXISTS "User_email_inbox_idx"
  ON "User" (lower(btrim("email")) text_pattern_ops);

CREATE INDEX IF NOT EXISTS "User_email_gmail_inbox_idx"
  ON "User" (replace(split_part(split_part(lower(btrim("email")), '@', 1), '+', 1), '.', ''))
  WHERE split_part(lower(btrim("email")), '@', 2) IN ('gmail.com', 'googlemail.com');

-- Down (manual rollback). The indexes hold no row data of their own; outside Prisma's
-- transaction DROP INDEX CONCURRENTLY does not block reads:
-- DROP INDEX CONCURRENTLY IF EXISTS "User_email_inbox_idx";
-- DROP INDEX CONCURRENTLY IF EXISTS "User_email_gmail_inbox_idx";
