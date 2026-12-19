-- Expand only: intake screening facts on each bug report, which the previous release never names.
-- Ops module. One ALTER; the reasons default to an empty list, the rest are nullable.
-- No index: summaries read a range on the existing createdAt index.
ALTER TABLE "BugReport"
  ADD COLUMN IF NOT EXISTS "screeningVerdict" TEXT,
  ADD COLUMN IF NOT EXISTS "screeningReasons" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "callerBucket" TEXT,
  ADD COLUMN IF NOT EXISTS "titleFingerprint" TEXT;
