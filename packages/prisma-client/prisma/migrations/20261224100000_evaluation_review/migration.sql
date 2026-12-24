-- IRREVERSIBLE: this migration only adds a nullable column to annotations and creates the review
-- batch table of online evaluations (ADR-281). Dropping either is an operator step confirmed in Ops.
ALTER TABLE "Annotation" ADD COLUMN IF NOT EXISTS "correction" JSONB;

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
