-- The domains a `signup:ban-domain` request names, signed with the approval (ADR-210).
ALTER TABLE "StaffAccessRequest" ADD COLUMN IF NOT EXISTS "bannedDomains" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
