-- Tombstones of realtime sessions whose trace was erased, owned by gateway (ADR-217 §10).
--
-- GatewayRealtimeSession gains erasurePending: the row keeps only what report matching and
-- billing need, and a worker sweep deletes it once it is past the late-report window.
--
-- Expand only: the column is defaulted, so the release still serving keeps inserting sessions
-- without naming it.
--
-- Spec: specs/ai-gateway/realtime-sessions.feature
--
-- IRREVERSIBLE: there is no down migration. The schema part reverses by hand:
--
--   DROP INDEX "GatewayRealtimeSession_erasurePending_mintedAt_idx";
--   ALTER TABLE "GatewayRealtimeSession" DROP COLUMN "erasurePending";

ALTER TABLE "GatewayRealtimeSession"
    ADD COLUMN IF NOT EXISTS "erasurePending" BOOLEAN NOT NULL DEFAULT false;

-- Ops pre-build note: this index lands on an existing table, and a plain build
-- blocks its writes while it runs. A deployment with real traffic builds it
-- ahead, outside Prisma's transaction, as in 20261006120000_process_outbox_lease_by_process_index:
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "GatewayRealtimeSession_erasurePending_mintedAt_idx"
--     ON "GatewayRealtimeSession" ("erasurePending", "mintedAt");
-- and this statement is then the no-op that records the same intent.
CREATE INDEX IF NOT EXISTS "GatewayRealtimeSession_erasurePending_mintedAt_idx"
    ON "GatewayRealtimeSession"("erasurePending", "mintedAt");
