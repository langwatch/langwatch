-- Every permission check reads the live grants of one user, group or API key:
-- "organizationId", "principalType", "principalId", fenced on the row not being revoked.
-- "Grant_organizationId_principalType_principalId_idx" looks made for that read, and no check uses
-- it. It is partial on "scopeType" <> 'RESOURCE', and Prisma sends the scope types as text it casts
-- to the enum. Postgres does not fold that cast while planning, so it cannot prove the condition
-- holds and leaves the index out. It then reads every live grant of the organization, on each check.
--
-- This index is partial on "revokedAt" IS NULL instead, which the read states word for word. Prisma
-- cannot declare a partial index, so schema.prisma names it in a comment.
--
-- ops pre-build: a deployment with real traffic can build it ahead of the release, outside Prisma's
-- transaction, where CONCURRENTLY can run:
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "Grant_organizationId_principalType_principalId_live_idx"
--     ON "Grant" ("organizationId", "principalType", "principalId") WHERE "revokedAt" IS NULL;
-- and this statement then becomes a no-op. A failed concurrent build leaves an invalid index under
-- this name that IF NOT EXISTS skips: check pg_index.indisvalid for it and
-- DROP INDEX CONCURRENTLY before retrying.
--
-- LOCKING NOTE: left alone, the plain build takes a SHARE lock on "Grant" while it scans the table;
-- reads keep working and grant writes, revokes included, wait for it.
CREATE INDEX IF NOT EXISTS "Grant_organizationId_principalType_principalId_live_idx"
  ON "Grant" ("organizationId", "principalType", "principalId") WHERE "revokedAt" IS NULL;

-- Down (manual rollback): the index holds no row data of its own.
-- DROP INDEX CONCURRENTLY IF EXISTS "Grant_organizationId_principalType_principalId_live_idx";
