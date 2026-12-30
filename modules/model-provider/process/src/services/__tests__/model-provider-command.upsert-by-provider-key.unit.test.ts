// The project key's PUT names a provider by string: an existing row is updated, never duplicated.

import { ModelProviderNotFoundError } from "@langwatch/model-provider-contract";
import { describe, expect, it, vi } from "vitest";

import { ModelProviderCommandService } from "../model-provider-command.service.ts";

function serviceWith({ existingId }: { existingId?: string }) {
  const lookups: unknown[] = [];
  const repository = {
    getByProviderForProject: async (input: unknown) => {
      lookups.push(input);
      if (!existingId) throw new ModelProviderNotFoundError();
      return { id: existingId };
    },
  };
  const service = ModelProviderCommandService.create({ repository } as never);
  const upsert = vi.spyOn(service, "upsert").mockResolvedValue({} as never);

  return { service, upsert, lookups };
}

describe("ModelProviderCommandService.upsertByProviderKey", () => {
  describe("when the project already holds a row for the provider", () => {
    it("writes over that row's id, looked up at the project scope only", async () => {
      const { service, upsert, lookups } = serviceWith({ existingId: "provider-1" });

      await service.upsertByProviderKey({
        projectId: "project-1",
        provider: "openai",
        enabled: false,
      });

      expect(lookups).toEqual([
        { provider: "openai", projectScopes: [{ scopeType: "PROJECT", scopeId: "project-1" }] },
      ]);
      expect(upsert).toHaveBeenCalledWith(
        expect.objectContaining({ id: "provider-1", enabled: false }),
      );
    });
  });

  describe("when a key with no project writes its organization's provider", () => {
    const ORG = { scopeType: "ORGANIZATION", scopeId: "organization-1" } as const;

    function organizationServiceWith(rows: { id: string; provider: string; scopes: unknown[] }[]) {
      const repository = { findForOrganization: async () => rows };
      const service = ModelProviderCommandService.create({ repository } as never);
      const upsert = vi.spyOn(service, "upsert").mockResolvedValue({} as never);
      return { service, upsert };
    }

    it("writes over the one organization-level row of that provider", async () => {
      const { service, upsert } = organizationServiceWith([
        { id: "provider-org", provider: "bedrock", scopes: [ORG] },
        {
          id: "provider-project",
          provider: "bedrock",
          scopes: [{ scopeType: "PROJECT", scopeId: "project-1" }],
        },
        { id: "provider-other", provider: "openai", scopes: [ORG] },
      ]);

      await service.upsertByProviderKey({
        organizationId: "organization-1",
        provider: "bedrock",
        enabled: true,
      });

      expect(upsert).toHaveBeenCalledWith({
        organizationId: "organization-1",
        provider: "bedrock",
        enabled: true,
        id: "provider-org",
      });
    });

    it("creates a row scoped to the organization when it holds none", async () => {
      const { service, upsert } = organizationServiceWith([]);

      await service.upsertByProviderKey({
        organizationId: "organization-1",
        provider: "bedrock",
        enabled: true,
      });

      expect(upsert).toHaveBeenCalledWith({
        organizationId: "organization-1",
        provider: "bedrock",
        enabled: true,
        scopes: [ORG],
      });
    });

    it("refuses when the organization holds more than one row of that provider", async () => {
      const { service, upsert } = organizationServiceWith([
        { id: "a", provider: "bedrock", scopes: [ORG] },
        { id: "b", provider: "bedrock", scopes: [ORG] },
      ]);

      await expect(
        service.upsertByProviderKey({
          organizationId: "organization-1",
          provider: "bedrock",
          enabled: true,
        }),
      ).rejects.toMatchObject({ code: "model_provider_ambiguous", meta: { ids: ["a", "b"] } });
      expect(upsert).not.toHaveBeenCalled();
    });

    it("writes the organization-level row an id names among several", async () => {
      const { service, upsert } = organizationServiceWith([
        { id: "a", provider: "bedrock", scopes: [ORG] },
        { id: "b", provider: "bedrock", scopes: [ORG] },
      ]);

      await service.upsertByProviderKey({
        id: "b",
        organizationId: "organization-1",
        provider: "bedrock",
        enabled: true,
      });

      expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ id: "b" }));
    });

    it("refuses an id that names a project-level row", async () => {
      const { service, upsert } = organizationServiceWith([
        {
          id: "provider-project",
          provider: "bedrock",
          scopes: [{ scopeType: "PROJECT", scopeId: "project-1" }],
        },
      ]);

      await expect(
        service.upsertByProviderKey({
          id: "provider-project",
          organizationId: "organization-1",
          provider: "bedrock",
          enabled: true,
        }),
      ).rejects.toMatchObject({ code: "model_provider_not_found" });
      expect(upsert).not.toHaveBeenCalled();
    });
  });

  describe("when the project holds none", () => {
    it("writes without an id so a row is created", async () => {
      const { service, upsert } = serviceWith({});

      await service.upsertByProviderKey({
        projectId: "project-1",
        provider: "openai",
        enabled: true,
      });

      expect(upsert).toHaveBeenCalledWith({
        projectId: "project-1",
        provider: "openai",
        enabled: true,
      });
    });
  });
});
