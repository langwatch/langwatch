-- IRREVERSIBLE: adds one nullable column with no default; a rollback leaves it in place for the
-- previous image, which never reads it. Dropping it is an operator step confirmed in Ops.
-- A short free-text category a person puts on an experiment result, beside their thumb and comment.
ALTER TABLE "ExperimentResultFeedback" ADD COLUMN IF NOT EXISTS "category" TEXT;
