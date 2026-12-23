/**
 * Who decides where the prompts of a personal project go (ADR-272), through the real app over
 * memory stores. Whether somebody is the owner is authz's answer; this fake gives it.
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 */
import type { AuthzApi, AuthzPrincipalRef } from "@langwatch/authz-contract";
import type { ModelDefaultScope, ModelProvider } from "@langwatch/model-provider-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryModelProviderRepositories } from "../../repositories/memory/memory.model-provider.repositories.ts";
import {
  RecordingCredentialProbe,
  StubCodexAccounts,
} from "../../transport/__tests__/model-provider.harness.ts";
import type { ModelProviderModule } from "../model-provider.app.ts";
import {
  createModelProviderTestApp,
  createModelProviderTestProjects,
} from "./model-provider.fixture.ts";

const ORGANIZATION = "organization-1";
const OLIVES = { projectId: "project-olive", teamId: "team-olive" };
const NOBODYS = { projectId: "project-nobody", teamId: "team-nobody" };
const SHARED = { projectId: "project-shop", teamId: "team-shop" };
type Place = typeof OLIVES;
const teamOf = (projectId: string) => projectId.replace("project-", "team-");
const projectOf = (teamId: string) => teamId.replace("team-", "project-");

const OPENAI = { OPENAI_API_KEY: "sk-invented" };
const ANTHROPIC = { ANTHROPIC_API_KEY: "sk-invented" };
const at = (scopeType: "PROJECT" | "TEAM", scopeId: string): ModelDefaultScope[] => [
  { scopeType, scopeId },
];

function storedProvider({ projectId }: Place): ModelProvider {
  return {
    id: `provider-${projectId}`,
    organizationId: ORGANIZATION,
    provider: "openai",
    name: "OpenAI",
    enabled: true,
    routingHandle: null,
    scopes: at("PROJECT", projectId),
    customKeys: OPENAI,
    customModels: [],
    customEmbeddingsModels: [],
    extraHeaders: [],
    rateLimitRpm: null,
    rateLimitTpm: null,
    rateLimitRpd: null,
    fallbackPriorityGlobal: null,
    providerConfig: null,
    createdAt: new Date("2026-09-01T00:00:00.000Z"),
    updatedAt: new Date("2026-09-01T00:00:00.000Z"),
  };
}

/** Everybody here holds every permission, so what is refused is refused by the owner rule alone. */
async function world({ isOverseerOn }: { isOverseerOn: boolean }) {
  /** The people and keys that count as the owner of a personal project, or none on record. */
  const owners: Record<string, readonly string[]> = {
    [OLIVES.projectId]: ["olive", "key-olive"],
    [OLIVES.teamId]: ["olive", "key-olive"],
    [NOBODYS.projectId]: [],
    [NOBODYS.teamId]: [],
  };
  const repositories = MemoryModelProviderRepositories.create();
  for (const place of [OLIVES, NOBODYS, SHARED]) {
    await repositories.providers.create(storedProvider(place), { userId: null, apiKeyId: null });
    await repositories.defaults.save({
      id: `config-${place.projectId}`,
      organizationId: ORGANIZATION,
      config: { DEFAULT: "openai/gpt-5-mini" },
      scopes: at("PROJECT", place.projectId),
      authorId: null,
    });
  }
  const probe = RecordingCredentialProbe.create({ outcome: "verified", valid: true });
  const base = createModelProviderTestProjects();
  const getWithTeam: ProjectApi["getWithTeam"] = async (id) => {
    const project = await base.getWithTeam(id);
    const teamId = teamOf(id);
    return { ...project, teamId, team: { ...project.team, id: teamId } };
  };
  const app = createModelProviderTestApp({
    repositories,
    infrastructure: {
      credentialProbe: probe,
      codexAccounts: StubCodexAccounts.create({ status: "pending" }),
    },
    dependencies: {
      projects: createApiFixture<ProjectApi>({
        getWithTeam,
        findWithTeam: getWithTeam,
        findOrganizationId: async () => ORGANIZATION,
      }),
      organizations: createApiFixture<OrganizationApi>({
        getBillingProfile: async () => ({
          id: ORGANIZATION,
          name: "Acme",
          billingCustomerId: null,
        }),
        getTeamById: async ({ teamId }) => (await getWithTeam(projectOf(teamId))).team,
      }),
      permissions: createApiFixture<AuthzApi>({
        getDecision: async () => ({ permitted: true, organizationRole: null }),
        getApiKeyProjectDecision: async ({ projectId }) => ({
          outcome: "allowed",
          scope: { projectId, teamId: teamOf(projectId), organizationId: ORGANIZATION },
        }),
        hasApiKeyPermission: async () => true,
        getStanding: async () => ({ person: true, organization: true }),
        passesOwnerOnlyRule: async ({ asker, scope }) => {
          const ownedBy = owners[scope.id];
          if (isOverseerOn || ownedBy === undefined) return true;
          return asker !== null && ownedBy.includes(asker.id);
        },
      }),
    },
  });
  const stored = async () =>
    structuredClone({
      providers: await repositories.providers.findForOrganization(ORGANIZATION),
      defaults: await repositories.defaults.findForOrganization(ORGANIZATION),
    });

  return { app, probe, stored, owners };
}

/** Each thing a signed-in person can do to where the prompts of a project, or its team, go. */
const DECISIONS: Record<
  string,
  (input: { app: ModelProviderModule; place: Place; by: { id: string } }) => Promise<unknown>
> = {
  "adds a provider to the project": ({ app, place: { projectId }, by }) =>
    app.upsert({ projectId, provider: "anthropic", enabled: true, customKeys: ANTHROPIC }, by),
  "adds a provider to its team": ({ app, place: { teamId }, by }) =>
    app.upsert(
      {
        organizationId: ORGANIZATION,
        provider: "anthropic",
        enabled: true,
        customKeys: ANTHROPIC,
        scopes: at("TEAM", teamId),
      },
      by,
    ),
  "changes its provider": ({ app, place: { projectId }, by }) =>
    app.upsert({ id: `provider-${projectId}`, projectId, provider: "openai", enabled: false }, by),
  "moves its provider to the organization": ({ app, place: { projectId }, by }) =>
    app.upsert(
      {
        id: `provider-${projectId}`,
        projectId,
        provider: "openai",
        enabled: true,
        scopes: [{ scopeType: "ORGANIZATION", scopeId: ORGANIZATION }],
      },
      by,
    ),
  "sets its default while saving an organization provider": ({ app, place: { projectId }, by }) =>
    app.upsert(
      {
        projectId,
        provider: "anthropic",
        enabled: true,
        customKeys: ANTHROPIC,
        scopes: [{ scopeType: "ORGANIZATION", scopeId: ORGANIZATION }],
        defaultModel: "anthropic/claude-sonnet-4-5",
      },
      by,
    ),
  "deletes its provider": ({ app, place: { projectId }, by }) =>
    app.delete(
      { id: `provider-${projectId}`, organizationId: ORGANIZATION, provider: "openai" },
      by,
    ),
  "sets one default model": ({ app, place: { projectId }, by }) =>
    app.setDefault(
      { scope: at("PROJECT", projectId)[0]!, key: "FAST", model: "openai/gpt-5-mini" },
      by,
    ),
  "saves the project's default models": ({ app, place: { projectId }, by }) =>
    app.saveDefaultConfig({ id: `config-${projectId}`, config: { DEFAULT: "openai/gpt-5" } }, by),
  "saves its team's default models": ({ app, place: { teamId }, by }) =>
    app.saveDefaultConfig({ config: { DEFAULT: "openai/gpt-5" }, scopes: at("TEAM", teamId) }, by),
  "deletes the default models": ({ app, place: { projectId }, by }) =>
    app.deleteDefaultConfig({ id: `config-${projectId}` }, by),
  "starts a Codex sign-in": ({ app, place: { projectId }, by }) =>
    app.startCodexDeviceSignIn({ projectId }, by),
  "sets the Codex defaults": ({ app, place: { projectId }, by }) =>
    app.applyCodexCodingDefaults({ scopes: at("PROJECT", projectId) }, by),
  "checks a typed key": ({ app, place: { projectId }, by }) =>
    app.validateApiKey({ projectId, provider: "openai", customKeys: OPENAI }, by),
  "checks the stored key against an address": ({ app, place: { projectId }, by }) =>
    app.validateStoredKey(
      { projectId, provider: "openai", customBaseUrl: "https://models.example.com" },
      by,
    ),
};

/** Asked of the owner too, but only refusals are proven: past them a provider is reached. */
const CHECKS_PAST_THE_RULE: typeof DECISIONS = {
  "tests the stored connection": ({ app, place: { projectId }, by }) =>
    app.testConnection({ projectId, modelProviderId: `provider-${projectId}` }, by),
  "finishes a Codex sign-in": ({ app, place: { projectId }, by }) =>
    app.completeCodexDeviceSignIn(
      {
        projectId,
        scopes: at("PROJECT", projectId),
        setAsCodingDefaults: false,
        deviceAuthId: "device-auth-1",
        userCode: "ABCD-EFGH",
      },
      by,
    ),
};

const refused = { code: "personal_project_model_settings_owner_only", httpStatus: 403 };

describe("given an organization with overseer access off", () => {
  /** @scenario "PP47 Only the owner decides where her prompts go" */
  it.each(Object.entries({ ...DECISIONS, ...CHECKS_PAST_THE_RULE }))(
    "refuses anybody else who %s, and stores and asks nothing",
    async (_what, decide) => {
      const { app, probe, stored } = await world({ isOverseerOn: false });
      const before = await stored();

      for (const id of ["adam", "ada", "vera"]) {
        await expect(decide({ app, place: OLIVES, by: { id } }), id).rejects.toMatchObject(refused);
      }
      for (const id of ["adam", "ada", "vera", "olive"]) {
        await expect(decide({ app, place: NOBODYS, by: { id } }), id).rejects.toMatchObject(
          refused,
        );
      }

      expect(await stored()).toEqual(before);
      expect([...probe.probed, ...probe.probedStored]).toEqual([]);
    },
  );

  /** @scenario "PP47 Only the owner decides where her prompts go" */
  it.each(Object.entries(DECISIONS))("lets whom it lets in be who %s", async (_what, decide) => {
    const { app, owners } = await world({ isOverseerOn: false });

    await expect(decide({ app, place: OLIVES, by: { id: "olive" } })).resolves.not.toThrow();

    owners[NOBODYS.projectId] = ["hugo"];
    owners[NOBODYS.teamId] = ["hugo"];
    await expect(decide({ app, place: NOBODYS, by: { id: "hugo" } })).resolves.not.toThrow();
  });

  /** @scenario "PP47 Only the owner decides where her prompts go" */
  it("refuses a key that is not the owner's to save a provider, and lets her own", async () => {
    const { app, stored } = await world({ isOverseerOn: false });
    const before = await stored();
    const save = (requestedBy: { apiKeyId: string | null; userId: string | null }) =>
      app.upsertUnattributed({
        projectId: OLIVES.projectId,
        provider: "openai",
        enabled: false,
        requestedBy,
      });

    for (const requestedBy of [
      { apiKeyId: "key-adam", userId: "adam" },
      { apiKeyId: "key-olive-by-adam", userId: "olive" },
      { apiKeyId: "key-organization", userId: null },
      { apiKeyId: null, userId: null },
    ]) {
      await expect(save(requestedBy)).rejects.toMatchObject(refused);
    }
    expect(await stored()).toEqual(before);

    await expect(save({ apiKeyId: "key-olive", userId: "olive" })).resolves.toMatchObject({
      enabled: false,
    });
  });

  /** @scenario "PP47 Only the owner decides where her prompts go" */
  it("refuses a key that is not the owner's the default models, on her project and team", async () => {
    const { app } = await world({ isOverseerOn: false });
    const ask = (asker: AuthzPrincipalRef, scopes: ModelDefaultScope[]) =>
      app.assertApiKeyMayWriteDefaultScopes({
        apiKey: { apiKeyId: asker.id, userId: "olive", organizationId: ORGANIZATION },
        scopes,
      });

    for (const scopes of [at("PROJECT", OLIVES.projectId), at("TEAM", OLIVES.teamId)]) {
      await expect(ask({ type: "apiKey", id: "key-olive-by-adam" }, scopes)).rejects.toMatchObject(
        refused,
      );
      await expect(ask({ type: "apiKey", id: "key-olive" }, scopes)).resolves.toBeUndefined();
    }
  });

  /** @scenario "PP47 Only the owner decides where her prompts go" */
  it.each(Object.entries(DECISIONS))(
    "leaves a shared project to whoever holds the permission and %s",
    async (_what, decide) => {
      const { app } = await world({ isOverseerOn: false });

      await expect(decide({ app, place: SHARED, by: { id: "mia" } })).resolves.not.toThrow();
    },
  );
});

describe("given an organization with overseer access on", () => {
  /** @scenario "PP47b With overseer access on, an admin changes the model settings" */
  it.each(Object.entries(DECISIONS))("lets an admin be the one who %s", async (_what, decide) => {
    for (const place of [OLIVES, NOBODYS, SHARED]) {
      const { app } = await world({ isOverseerOn: true });
      await expect(decide({ app, place, by: { id: "adam" } })).resolves.not.toThrow();
    }
  });
});
