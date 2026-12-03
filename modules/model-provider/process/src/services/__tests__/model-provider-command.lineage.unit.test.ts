// A model provider records, once at creation, the person and API key it descends from, and a
// suspended organisation creates none (ADR-210). The module is composed as production composes it,
// over memory repositories; only the authz and API key peers are doubles.
// Spec: modules/model-provider/specs/model-provider-lineage.feature

import { HandledError } from "@langwatch/handled-error";
import { describe, expect, it } from "vitest";

import {
  createModelProviderTestApiKey,
  createModelProviderTestApiKeys,
  createModelProviderTestApp,
  createModelProviderTestPermissions,
  createModelProviderTestRepositories,
} from "../../app/__tests__/model-provider.fixture.ts";
import { MemoryModelProviderDatabase } from "../../repositories/memory/memory.model-provider.database.ts";

const ORGANIZATION_ID = "organization-1";
const PROJECT_ID = "project-1";
const SERVICE_KEY = createModelProviderTestApiKey({
  id: "key_service",
  organizationId: ORGANIZATION_ID,
  lineageUserId: "alice",
});
const OPENAI = {
  projectId: PROJECT_ID,
  provider: "openai",
  enabled: true,
  customKeys: { OPENAI_API_KEY: "sk-invented" },
};

function harness({ suspendedOrganizationIds = ["organization-elsewhere"] } = {}) {
  const database = MemoryModelProviderDatabase.create();
  const app = createModelProviderTestApp({
    repositories: createModelProviderTestRepositories(database),
    dependencies: {
      permissions: createModelProviderTestPermissions({
        writerIds: ["bob"],
        suspendedOrganizationIds,
      }),
      apiKeys: createModelProviderTestApiKeys([SERVICE_KEY]),
    },
  });

  return { app, database };
}

async function codeOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return HandledError.isHandled(error) ? error.code : error;
  }
  return null;
}

describe("a model provider's lineage", () => {
  describe("when an API key creates a model provider", () => {
    /** @scenario A model provider made through an API key records that key and its person */
    it("records the key's person and the key", async () => {
      const { app, database } = harness();

      const saved = await app.upsertUnattributed({
        ...OPENAI,
        requestedBy: { apiKeyId: SERVICE_KEY.id, userId: null },
      });

      expect(database.providers.get(saved.id)?.organizationId).toBe(ORGANIZATION_ID);
      expect(database.lineages.get(saved.id)).toEqual({
        userId: "alice",
        apiKeyId: SERVICE_KEY.id,
      });
    });
  });

  describe("when a signed-in person creates a model provider", () => {
    /** @scenario A model provider made by a signed-in person records that person */
    it("records that person and no requesting key", async () => {
      const { app, database } = harness();

      const saved = await app.upsert(OPENAI, { id: "bob" });

      expect(database.providers.has(saved.id)).toBe(true);
      expect(database.lineages.get(saved.id)).toEqual({ userId: "bob", apiKeyId: null });
    });
  });

  describe("when an existing model provider is updated", () => {
    /** @scenario An update leaves a model provider's lineage alone */
    it("keeps the lineage it was created with", async () => {
      const { app, database } = harness();
      const created = await app.upsert(OPENAI, { id: "bob" });

      await app.upsertUnattributed({
        projectId: PROJECT_ID,
        provider: "openai",
        enabled: false,
        requestedBy: { apiKeyId: SERVICE_KEY.id, userId: null },
      });

      expect(database.providers.size).toBe(1);
      expect(database.providers.get(created.id)?.enabled).toBe(false);
      expect(database.lineages.get(created.id)).toEqual({ userId: "bob", apiKeyId: null });
    });
  });
});

describe("a suspended organisation", () => {
  describe("when a signed-in person creates a model provider where nobody stands", () => {
    /** @scenario A suspended organisation creates no model provider by any route */
    it("refuses with organization_suspended and writes nothing", async () => {
      const { app, database } = harness({ suspendedOrganizationIds: [ORGANIZATION_ID] });

      expect(await codeOf(() => app.upsert(OPENAI, { id: "bob" }))).toBe("organization_suspended");
      expect(database.providers.size).toBe(0);
      expect(database.lineages.size).toBe(0);
    });
  });

  describe("when an API key creates a model provider where nobody stands", () => {
    /** @scenario A suspended organisation creates no model provider by any route */
    it("refuses with organization_suspended and writes nothing", async () => {
      const { app, database } = harness({ suspendedOrganizationIds: [ORGANIZATION_ID] });

      expect(
        await codeOf(() =>
          app.upsertUnattributed({
            ...OPENAI,
            requestedBy: { apiKeyId: SERVICE_KEY.id, userId: null },
          }),
        ),
      ).toBe("organization_suspended");
      expect(database.providers.size).toBe(0);
      expect(database.lineages.size).toBe(0);
    });
  });
});
