-- IRREVERSIBLE: creates "ExperimentResultFeedback". A rollback leaves it in place: the previous
-- release never reads it, so a revert must delete its rows. It holds people's comments on outputs,
-- erased with the user, the project or the trace. Experiment module.
CREATE TABLE IF NOT EXISTS "ExperimentResultFeedback" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "experimentId" TEXT NOT NULL,
    "resultKey" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "rowIndex" INTEGER NOT NULL,
    "targetId" TEXT NOT NULL,
    "traceId" TEXT,
    "userId" TEXT,
    "verdict" TEXT NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ExperimentResultFeedback_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ExperimentResultFeedback_result_author_key" ON "ExperimentResultFeedback"("projectId", "experimentId", "resultKey", "userId");
CREATE INDEX IF NOT EXISTS "ExperimentResultFeedback_projectId_traceId_idx" ON "ExperimentResultFeedback"("projectId", "traceId");
CREATE INDEX IF NOT EXISTS "ExperimentResultFeedback_userId_idx" ON "ExperimentResultFeedback"("userId");
