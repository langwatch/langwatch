-- IRREVERSIBLE: PostgreSQL cannot remove a value from an enum type. The value
-- is inert on a build that never writes it.
-- An automation that labels the traces it matches (modules/automation/specs/trigger-add-label.feature).
ALTER TYPE "TriggerAction" ADD VALUE IF NOT EXISTS 'ADD_LABEL';
