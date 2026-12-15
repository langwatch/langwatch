-- The seat a SCIM create or a first single sign-on lands on: FULL (default) or LITE.
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "directorySeat" TEXT NOT NULL DEFAULT 'FULL';
