-- IRREVERSIBLE: creates "TraceErasureRequest". A rollback leaves it in place: it is the record an
-- auditor reads of each GDPR erasure request. Dropping it is an operator step confirmed in Ops.
-- Trace module, ADR-217.
CREATE TABLE IF NOT EXISTS "TraceErasureRequest" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "requestedByUserId" TEXT NOT NULL,
    "reference" TEXT,
    "subjectKind" TEXT NOT NULL,
    "subjectUserId" TEXT,
    "source" TEXT NOT NULL,
    "projectIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "traceCount" INTEGER NOT NULL,
    "erasedTraceCount" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL,
    "progress" JSONB NOT NULL,
    "timeline" JSONB NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL,
    "erasingStartedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "lastAppliedEventId" TEXT NOT NULL,
    "lastAcceptedAt" BIGINT NOT NULL,
    "lastOccurredAt" BIGINT NOT NULL,
    "projectionVersion" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TraceErasureRequest_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "TraceErasureRequest_organizationId_requestedAt_idx" ON "TraceErasureRequest"("organizationId", "requestedAt");
