-- IRREVERSIBLE: this migration only creates the table that marks each project's default topic evaluation.
-- Dropping a table is an operator step confirmed in Ops, never a migration.
CREATE TABLE IF NOT EXISTS "TopicDefaultEvaluation" (
    "projectId" TEXT NOT NULL,
    "evaluatorId" TEXT NOT NULL,
    "monitorId" TEXT,
    "backfillAfter" TEXT,
    "movedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TopicDefaultEvaluation_pkey" PRIMARY KEY ("projectId")
);
