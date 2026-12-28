-- When a meter checkpoint's in-flight total was written (ADR-201).
ALTER TABLE "BillingMeterCheckpoint" ADD COLUMN IF NOT EXISTS "pendingSince" TIMESTAMP(3);
