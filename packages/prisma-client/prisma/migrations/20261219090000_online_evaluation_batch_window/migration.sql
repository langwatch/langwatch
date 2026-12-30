-- IRREVERSIBLE: this migration only creates the batch window table of online evaluations (ADR-261).
-- Dropping a table is an operator step confirmed in Ops, never a migration.
CREATE TABLE IF NOT EXISTS "OnlineEvaluationBatchWindow" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "monitorId" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL,
    "matched" INTEGER NOT NULL DEFAULT 0,
    "sent" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "OnlineEvaluationBatchWindow_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "OnlineEvaluationBatchWindow_projectId_monitorId_periodEnd_key" ON "OnlineEvaluationBatchWindow"("projectId", "monitorId", "periodEnd");

CREATE INDEX IF NOT EXISTS "OnlineEvaluationBatchWindow_monitorId_periodEnd_idx" ON "OnlineEvaluationBatchWindow"("monitorId", "periodEnd");
