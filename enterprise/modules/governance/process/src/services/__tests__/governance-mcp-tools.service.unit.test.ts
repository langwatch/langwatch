import {
  type ApiKey,
  type ApiKeyApi,
  ApiKeyAlreadyRevokedError,
} from "@langwatch/api-key-contract";
import type { RecordAuditLogCommand } from "@langwatch/audit-log-contract";
import type { GovernanceRestApi } from "@langwatch/enterprise-governance-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { PersonalIngestionKeyService } from "../../features/personal/services/personal-ingestion-key.service.ts";
import { MemoryGovernanceStore } from "../../repositories/memory/memory.governance.store.ts";
import { MemoryIngestionTemplateRepository } from "../../repositories/memory/memory.ingestion-template.repository.ts";
import { GovernanceMcpToolsService } from "../governance-mcp-tools.service.ts";
import { recordingServer } from "./support/recording-mcp-server.fixture.ts";

function registered({ callerUserId, allowed }: { callerUserId?: string; allowed: boolean }) {
  const asked: string[] = [];
  const service = GovernanceMcpToolsService.create({
    projects: createApiFixture<ProjectApi>({
      getOrganizationId: async () => "org_1",
    }),
    governance: createApiFixture<GovernanceRestApi>({
      templateListForUser: async ({ organizationId }) => {
        asked.push(`list:${organizationId}`);
        return [];
      },
    }),
    permissions: { holdsOrganizationPermission: async () => allowed },
  });
  const { server, tools } = recordingServer();
  service.register({ server, projectId: "project_1", callerUserId });
  return { tools, asked };
}

function ingestionKey(overrides: Partial<ApiKey>): ApiKey {
  return {
    id: "ak_1",
    name: "Ingestion key (cursor)",
    description: null,
    organizationId: "org_1",
    userId: "user_1",
    createdByUserId: "user_1",
    createdByDeviceLabel: null,
    parentApiKeyId: null,
    lookupId: "lookup_1",
    permissionMode: "restricted",
    expiresAt: null,
    revokedAt: null,
    revocationCause: null,
    lastUsedAt: null,
    ingestSourceType: "cursor",
    ingestionTemplateId: null,
    createdAt: new Date(1_000),
    updatedAt: new Date(1_000),
    grants: [],
    ...overrides,
  };
}

/** The tools over the real personal-key service, so the door answers what main's did. */
async function withIngestionKeys({
  keys,
  alreadyRevoked = false,
}: {
  keys: ApiKey[];
  alreadyRevoked?: boolean;
}) {
  const created: unknown[] = [];
  const revoked: unknown[] = [];
  const audited: RecordAuditLogCommand[] = [];
  const templates = MemoryIngestionTemplateRepository.create(MemoryGovernanceStore.create());
  const template = await templates.createWithAudit({
    template: {
      slug: "cursor",
      sourceType: "cursor",
      displayName: "Cursor",
      description: null,
      iconAsset: null,
      credentialSchema: null,
      ottlRules: "",
      organizationId: "org_1",
    },
    callerUserId: "seed",
    surface: "hono",
  });
  const ingestionKeys = PersonalIngestionKeyService.create({
    auditLog: {
      record: async (command) => {
        audited.push(command);
        return { id: "audit_1", occurredAt: 0 };
      },
    },
    templates,
    organizations: createApiFixture<OrganizationApi>({
      getPersonalWorkspace: async () => ({
        team: { id: "team_p", name: "Personal", slug: "personal", createdAtMs: 0 },
        project: { id: "project_p", name: "Personal", slug: "p", apiKey: "k", createdAtMs: 0 },
      }),
    }),
    apiKeys: createApiFixture<ApiKeyApi>({
      findById: async ({ id }) => keys.find((key) => key.id === id) ?? null,
      create: async (input) => {
        created.push(input);
        return { token: "ik-lw-0123456789ab", apiKey: ingestionKey({ id: "ak_new" }) };
      },
      revoke: async ({ id, cause }) => {
        if (alreadyRevoked) throw new ApiKeyAlreadyRevokedError(id);
        revoked.push([id, cause]);
        return ingestionKey({ id });
      },
    }),
  });
  const service = GovernanceMcpToolsService.create({
    projects: createApiFixture<ProjectApi>({
      getOrganizationId: async () => "org_1",
    }),
    governance: createApiFixture<GovernanceRestApi>({
      ingestionKeyInstall: (input) => ingestionKeys.install(input),
      ingestionKeyRevoke: (input) => ingestionKeys.revoke(input),
    }),
    permissions: { holdsOrganizationPermission: async () => true },
  });
  const { server, tools } = recordingServer();
  service.register({ server, projectId: "project_1", callerUserId: "user_1" });
  return { tools, created, revoked, audited, templateId: template.id };
}

describe("GovernanceMcpToolsService", () => {
  describe("when a project-apiKey session lists its tools", () => {
    /** @scenario A project key's MCP session is offered only the template reads it can use */
    it("offers the two template reads, no template write and no ingestion key tool", () => {
      const { tools } = registered({ allowed: true });
      expect([...tools.keys()].toSorted()).toEqual([
        "governance_ingestion_templates_get",
        "governance_ingestion_templates_list",
      ]);
    });
  });

  describe("when either kind of session lists its tools", () => {
    /** @scenario "No MCP session is offered a tool that always fails for it" */
    it("offers the five template writes to neither, and no tool that needs the other kind", () => {
      const key = [...registered({ allowed: true }).tools.keys()];
      const person = [...registered({ callerUserId: "user_1", allowed: true }).tools.keys()];
      const writes = [
        "admin_list",
        "create",
        "update_ottl_rules",
        "clone_from_platform",
        "archive",
      ].map((verb) => `governance_ingestion_templates_${verb}`);

      for (const name of writes) expect([...key, ...person]).not.toContain(name);
      expect(key.filter((name) => name.startsWith("governance_ingestion_keys_"))).toEqual([]);
      expect(person.filter((name) => name.startsWith("governance_ingestion_templates_"))).toEqual(
        [],
      );
    });
  });

  describe("when a project-apiKey session reads the template list", () => {
    it("answers the organization's templates without a user", async () => {
      const { tools, asked } = registered({ allowed: false });
      const result = await tools.get("governance_ingestion_templates_list")!({});
      expect(asked).toEqual(["list:org_1"]);
      expect(result.content[0]!.text).toBe("[]");
    });
  });

  describe("when a person's MCP session lists its tools", () => {
    /** @scenario A person's MCP session is not offered the organization's ingestion templates */
    it("offers no template tool, the OTTL rules included, and still the person's own key tools", () => {
      const { tools, asked } = registered({ callerUserId: "user_1", allowed: true });

      expect([...tools.keys()].filter((name) => name.includes("ingestion_templates"))).toEqual([]);
      expect([...tools.keys()].toSorted()).toEqual([
        "governance_ingestion_keys_list",
        "governance_ingestion_keys_mint",
        "governance_ingestion_keys_revoke",
      ]);
      expect(asked).toEqual([]);
    });
  });

  describe("when an agent mints a key for a tool the CLI wraps", () => {
    /** @scenario "The MCP mint refuses a tool the CLI wraps" */
    it("refuses by code and creates no key", async () => {
      const { tools, created } = await withIngestionKeys({ keys: [] });

      await expect(
        tools.get("governance_ingestion_keys_mint")!({ source_type: "claude_code" }),
      ).rejects.toMatchObject({ code: "ingestion_key_source_not_allowed" });
      expect(created).toEqual([]);
    });
  });

  describe("when an agent revokes one of the caller's keys", () => {
    /** @scenario "An agent revokes one of the caller's own keys through the MCP tool" */
    it("revokes it with cause user and answers main's line", async () => {
      const { tools, revoked } = await withIngestionKeys({ keys: [ingestionKey({})] });

      const result = await tools.get("governance_ingestion_keys_revoke")!({ api_key_id: "ak_1" });
      expect(revoked).toEqual([["ak_1", "user"]]);
      expect(result.content[0]!.text).toBe("revoked ak_1");
    });

    /** @scenario "The MCP door's mint and revoke audit rows carry the mcp surface" */
    it("records the mint and revoke rows with the mcp surface", async () => {
      const { tools, audited, templateId } = await withIngestionKeys({ keys: [ingestionKey({})] });

      await tools.get("governance_ingestion_keys_mint")!({
        source_type: "cursor",
        template_id: templateId,
      });
      await tools.get("governance_ingestion_keys_revoke")!({ api_key_id: "ak_1" });
      expect(audited).toMatchObject([
        { action: "ingestionKey.mint", metadata: { surface: "mcp" } },
        { action: "ingestionKey.revoke", metadata: { surface: "mcp" } },
      ]);
    });

    /** @scenario "Revoking an already revoked key through the MCP tool is not an error" */
    it("answers revoked again when the key is already revoked", async () => {
      const { tools } = await withIngestionKeys({ keys: [ingestionKey({})], alreadyRevoked: true });

      const result = await tools.get("governance_ingestion_keys_revoke")!({ api_key_id: "ak_1" });
      expect(result.content[0]!.text).toBe("revoked ak_1");
    });

    /** @scenario "Another person's key answers not found through the MCP tool" */
    it("refuses another person's key as not found and revokes nothing", async () => {
      const { tools, revoked } = await withIngestionKeys({
        keys: [ingestionKey({ userId: "user_2" })],
      });

      await expect(
        tools.get("governance_ingestion_keys_revoke")!({ api_key_id: "ak_1" }),
      ).rejects.toMatchObject({ code: "ingestion_key_not_found" });
      expect(revoked).toEqual([]);
    });
  });
});
