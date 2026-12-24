-- The cost of a test of an unsaved online evaluation, which reports no result (ADR-244).
-- Previous release: its Prisma client cannot read an EVALUATION_TEST row. None exists until
-- release_online_evaluations_editor is on for a project, after every older release is gone.
ALTER TYPE "CostType" ADD VALUE IF NOT EXISTS 'EVALUATION_TEST';
