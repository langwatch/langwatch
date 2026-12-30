-- IRREVERSIBLE: adds the OverseerAccessRequest table (modules/organization/specs/overseer-access-request.feature).
-- A rollback leaves it in place; dropping a table is an operator step confirmed in Ops.
CREATE TABLE IF NOT EXISTS "OverseerAccessRequest" (
    "organizationId" TEXT NOT NULL,
    "requestedByUserId" TEXT NOT NULL,
    "reason" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL,
    "staffNotifiedAt" TIMESTAMP(3),

    CONSTRAINT "OverseerAccessRequest_pkey" PRIMARY KEY ("organizationId")
);
