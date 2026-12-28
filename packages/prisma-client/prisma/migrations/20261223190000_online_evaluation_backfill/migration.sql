-- IRREVERSIBLE: this migration only creates the backfill table of online evaluations (ADR-277).
-- Dropping a table is an operator step confirmed in Ops, never a migration.
CREATE TABLE IF NOT EXISTS "OnlineEvaluationBackfill" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "monitorId" TEXT NOT NULL,
    "runningMonitorId" TEXT,
    "evaluatorVersion" INTEGER,
    "monitorRevision" TIMESTAMP(3) NOT NULL,
    "fromAt" TIMESTAMP(3) NOT NULL,
    "toAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL,
    "stopReason" TEXT,
    "stopDetail" TEXT,
    "cursorAt" TIMESTAMP(3),
    "cursorTraceId" TEXT,
    "readAll" BOOLEAN NOT NULL DEFAULT false,
    "expected" INTEGER NOT NULL DEFAULT 0,
    "checked" INTEGER NOT NULL DEFAULT 0,
    "matched" INTEGER NOT NULL DEFAULT 0,
    "alreadyJudged" INTEGER NOT NULL DEFAULT 0,
    "sent" INTEGER NOT NULL DEFAULT 0,
    "judged" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "errorStreak" INTEGER NOT NULL DEFAULT 0,
    "spentUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "limitUsd" DOUBLE PRECISION,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "progressedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "OnlineEvaluationBackfill_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "OnlineEvaluationBackfill_runningMonitorId_key" ON "OnlineEvaluationBackfill"("runningMonitorId");

CREATE INDEX IF NOT EXISTS "OnlineEvaluationBackfill_projectId_monitorId_createdAt_idx" ON "OnlineEvaluationBackfill"("projectId", "monitorId", "createdAt");
