-- The person an `account:suspend` request names, signed with the approval (ADR-209).
ALTER TABLE "StaffAccessRequest" ADD COLUMN IF NOT EXISTS "subjectUserId" TEXT;
