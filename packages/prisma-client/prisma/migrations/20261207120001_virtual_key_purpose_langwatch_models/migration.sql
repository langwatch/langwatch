-- A project's managed model key, which a LangWatch API key resolves to; never listed (lists read USER).
-- Previous release: its Prisma client cannot read a LANGWATCH_MODELS row. None exists until the
-- release_langwatch_models_api flag is on for an organization, after every older release is gone.
ALTER TYPE "VirtualKeyPurpose" ADD VALUE IF NOT EXISTS 'LANGWATCH_MODELS';
