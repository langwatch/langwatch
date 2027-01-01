-- IRREVERSIBLE: this migration only creates the daily check tables of online evaluations (ADR-283).
-- Dropping them is an operator step confirmed in Ops.
CREATE TABLE IF NOT EXISTS "EvaluationReviewCheck" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "monitorId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "evaluatorVersion" INTEGER,
    "compared" INTEGER NOT NULL,
    "agreed" INTEGER NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EvaluationReviewCheck_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "EvaluationReviewCheck_monitorId_kind_day_key" ON "EvaluationReviewCheck"("monitorId", "kind", "day");

CREATE INDEX IF NOT EXISTS "EvaluationReviewCheck_createdAt_idx" ON "EvaluationReviewCheck"("createdAt");

CREATE TABLE IF NOT EXISTS "EvaluationAuditResult" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "monitorId" TEXT NOT NULL,
    "evaluationId" TEXT NOT NULL,
    "traceId" TEXT NOT NULL,
    "evaluatorVersion" INTEGER,
    "model" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "agreement" TEXT NOT NULL,
    "passed" BOOLEAN,
    "label" TEXT,
    "error" TEXT,
    "costUsd" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EvaluationAuditResult_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "EvaluationAuditResult_projectId_evaluationId_key" ON "EvaluationAuditResult"("projectId", "evaluationId");

CREATE INDEX IF NOT EXISTS "EvaluationAuditResult_projectId_traceId_idx" ON "EvaluationAuditResult"("projectId", "traceId");

CREATE INDEX IF NOT EXISTS "EvaluationAuditResult_projectId_monitorId_createdAt_idx" ON "EvaluationAuditResult"("projectId", "monitorId", "createdAt");

CREATE INDEX IF NOT EXISTS "EvaluationAuditResult_createdAt_idx" ON "EvaluationAuditResult"("createdAt");

CREATE TABLE IF NOT EXISTS "EvaluationAuditSwitch" (
    "monitorId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "enabledById" TEXT NOT NULL,
    "enabledAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EvaluationAuditSwitch_pkey" PRIMARY KEY ("monitorId")
);
