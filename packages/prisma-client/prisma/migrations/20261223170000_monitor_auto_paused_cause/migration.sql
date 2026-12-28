-- The cause of the error a monitor paused itself over, beside the sentence in autoPausedReason.
-- Null for a pause recorded before the column, or by a release that does not write it.
ALTER TABLE "Monitor" ADD COLUMN IF NOT EXISTS "autoPausedCause" TEXT;
