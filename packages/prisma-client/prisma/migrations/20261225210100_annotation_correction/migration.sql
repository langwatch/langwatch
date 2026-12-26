-- IRREVERSIBLE: this migration only adds a nullable column to annotations, the correct answer a person
-- gave to an evaluation (ADR-283). Dropping it is an operator step confirmed in Ops.
ALTER TABLE "Annotation" ADD COLUMN IF NOT EXISTS "correction" JSONB;
