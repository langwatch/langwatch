-- IRREVERSIBLE: adds three columns with defaults or nulls; a rollback leaves them in place for the
-- previous image, which never reads them. Dropping one is an operator step confirmed in Ops.
-- The seat a SCIM create or a first single sign-on lands on: FULL (default) or LITE.
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "directorySeat" TEXT NOT NULL DEFAULT 'FULL';

-- A held directory arrival waiting for a Lite Member seat, which a freed full seat never admits.
ALTER TABLE "OrganizationUser" ADD COLUMN IF NOT EXISTS "seatPendingLite" BOOLEAN NOT NULL DEFAULT false;

-- When an access notice's mail reached its recipients, apart from the claim that sends it.
ALTER TABLE "OrganizationAccessNotice" ADD COLUMN IF NOT EXISTS "deliveredAt" TIMESTAMP(3);
