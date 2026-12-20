-- IRREVERSIBLE: this migration only creates the topics of topic clustering online evaluations (ADR-262).
-- Dropping a table is an operator step confirmed in Ops, never a migration.
CREATE TABLE IF NOT EXISTS "EvaluationTopic" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "monitorId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "centroid" JSONB NOT NULL,
    "p95Distance" DOUBLE PRECISION NOT NULL,
    "embeddingsModel" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EvaluationTopic_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "EvaluationTopic_projectId_monitorId_idx" ON "EvaluationTopic"("projectId", "monitorId");
