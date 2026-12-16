-- How long an `ops:lease` lasts from its redeem, signed with the approval (ADR-219).
ALTER TABLE "StaffAccessRequest" ADD COLUMN IF NOT EXISTS "leaseMinutes" INTEGER;
