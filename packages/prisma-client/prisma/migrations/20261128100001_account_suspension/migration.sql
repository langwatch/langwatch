-- IRREVERSIBLE: creates "AccountSuspension". A rollback leaves it in place: it records what each
-- suspension changed, which a lift needs to give back exactly that. Dropping it is an operator
-- step confirmed in Ops. Account-suspension module, ADR-209.
CREATE TABLE IF NOT EXISTS "AccountSuspension" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "actor" JSONB NOT NULL,
    "failedSteps" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "retries" INTEGER NOT NULL DEFAULT 0,
    "lastRunAt" TIMESTAMP(3),
    "counts" JSONB NOT NULL,
    "needsHuman" JSONB NOT NULL DEFAULT '[]',
    "wasDeactivated" BOOLEAN NOT NULL DEFAULT false,
    "disabledOrganizationIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "stoppedProjectIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "suspendedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "liftedAt" TIMESTAMP(3),
    "liftedByUserId" TEXT,
    "liftReason" TEXT,
    "liftAttemptId" TEXT,
    CONSTRAINT "AccountSuspension_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "AccountSuspension_userId_idx" ON "AccountSuspension"("userId");
CREATE INDEX IF NOT EXISTS "AccountSuspension_suspendedAt_idx" ON "AccountSuspension"("suspendedAt");
CREATE INDEX IF NOT EXISTS "AccountSuspension_status_idx" ON "AccountSuspension"("status");
-- At most one suspension per person that is not lifted: a new one waits for a lift to finish.
CREATE UNIQUE INDEX IF NOT EXISTS "AccountSuspension_unlifted_userId_key" ON "AccountSuspension"("userId") WHERE "status" <> 'lifted';
