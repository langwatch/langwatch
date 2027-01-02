-- The short page tours a person has closed, by name, so each opens once for them on any project,
-- browser or device (modules/user/specs/user.feature). Empty is "none closed", true of everybody
-- today, so nothing is rewritten.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "dismissedTours" TEXT[] DEFAULT ARRAY[]::TEXT[];
