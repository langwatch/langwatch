-- IRREVERSIBLE: this migration only creates the review batch table of online evaluations (ADR-283).
-- Dropping it is an operator step confirmed in Ops.
CREATE TABLE IF NOT EXISTS "EvaluationReviewBatch" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "monitorId" TEXT NOT NULL,
    "evaluatorVersion" INTEGER,
    "items" JSONB NOT NULL,
    "reviews" JSONB NOT NULL DEFAULT '{}',
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    "openMonitorId" TEXT,

    CONSTRAINT "EvaluationReviewBatch_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "EvaluationReviewBatch_openMonitorId_key" ON "EvaluationReviewBatch"("openMonitorId");

CREATE INDEX IF NOT EXISTS "EvaluationReviewBatch_projectId_monitorId_closedAt_idx" ON "EvaluationReviewBatch"("projectId", "monitorId", "closedAt");
