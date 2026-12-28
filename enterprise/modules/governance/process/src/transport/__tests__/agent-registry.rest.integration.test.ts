/**
 * The agent registry door over the real governance application and memory repositories:
 * access, paging, filters, the change feed and the settings. Spec: specs/agent-registry.feature,
 * specs/cloud-agent-discovery.feature
 */
import type { Agent, AgentApi } from "@langwatch/agent-contract";
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import {
  canonicalErrorResponse,
  createRestRuntime,
  recordOrganizationCredential,
} from "@langwatch/api/rest";
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthApi } from "@langwatch/auth-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { EnterpriseGatewayApi } from "@langwatch/enterprise-gateway-contract";
import type { ScimApi } from "@langwatch/enterprise-scim-contract";
import type { EntitlementApi, Plan } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import { HandledError } from "@langwatch/handled-error";
import type { LogApi } from "@langwatch/log-contract";
import type { MetricApi } from "@langwatch/metric-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { ResourceScope } from "@langwatch/process";
import type { ProjectApi } from "@langwatch/project-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { Temporal } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";
import type { WebhookApi } from "@langwatch/webhook-contract";
import { describe, expect, it } from "vitest";

import { GovernanceModule } from "../../app/governance.app.ts";
import type { RegistryDraft } from "../../features/registry/rules/registry-entry.rules.ts";
import { planRegistryChanges } from "../../features/registry/rules/registry-reconcile.rules.ts";
import { MemoryGovernanceRepositories } from "../../repositories/memory/memory.governance.repositories.ts";
import {
  type PersonalProjects,
  personalProjectsAuthz,
  type RecordedLooks,
} from "../../services/__tests__/personal-projects.fixture.ts";
import { agentRegistryRest } from "../agent-registry.rest.ts";

const ORG = "org-1";
const KEY = "org-key";

class TestCredentialError extends HandledError {
  constructor() {
    super("unauthorized", "Invalid credential", { httpStatus: 401 });
  }
}

class TestKeyPermissionError extends HandledError {
  constructor() {
    super("forbidden", "Outside the key's ceiling", { httpStatus: 403 });
  }
}

function draft(name: string): RegistryDraft {
  const seen = Temporal.Instant.from("2026-11-01T00:00:00Z");
  return {
    sourceKey: `langwatch:${name}`,
    source: "langwatch",
    management: "managed",
    shadow: false,
    dormant: false,
    platform: null,
    labels: {},
    owner_label: null,
    kind: "signature",
    name,
    description: null,
    source_version: null,
    project_id: "project-1",
    environment: null,
    owner: null,
    endpoints: [],
    model: null,
    instructions: null,
    capabilities: ["signature"],
    tools: [],
    firstSeenAt: seen,
    lastSeenAt: null,
  };
}

const AGENT: Agent = {
  id: "agent-1",
  projectId: "project-1",
  name: "Field agent",
  workflowId: null,
  copiedFromAgentId: null,
  archivedAt: null,
  createdAt: new Date("2026-11-01T00:00:00Z"),
  updatedAt: new Date("2026-11-01T00:00:00Z"),
  type: "connected",
  config: { parameters: [], sdk: { name: "langwatch", version: "1.0.0", language: "python" } },
};

function planOfType(type: string): Plan {
  return {
    planSource: "subscription",
    type,
    name: type,
    free: type === "FREE",
    maxMembers: 10,
    maxMembersLite: 10,
    maxMembersDeveloper: 0,
    maxMessagesPerMonth: 1000,
    canPublish: true,
    prices: { USD: 0, EUR: 0 },
  };
}

async function buildApi({
  grants = ["governance:view"],
  planType = "ENTERPRISE",
  personal,
  closed,
  looks,
}: {
  grants?: string[];
  planType?: string;
  personal?: PersonalProjects;
  closed?: boolean;
  /** Every look the registry asks authz to record, in order. */
  looks?: RecordedLooks;
} = {}) {
  const repositories = MemoryGovernanceRepositories.create();
  const app = await GovernanceModule.create({
    config: void 0,
    repositories,
    dependencies: {
      webhooks: createApiFixture<WebhookApi>(),
      notifications: createApiFixture<NotificationService>(),
      agents: createApiFixture<AgentApi>({
        list: async () => ({
          data: [AGENT],
          pagination: { page: 1, limit: 200, total: 1, totalPages: 1 },
        }),
        platformUrl: () => "https://app.langwatch.test/agents",
      }),
      projects: createApiFixture<ProjectApi>({
        getOrganizationId: async () => ORG,
        findLiveNonGovernanceIdsByOrganization: async () => ["project-1"],
        listNamesByIds: async () => [],
      }),
      auth: createApiFixture<AuthApi>(),
      entitlements: createApiFixture<EntitlementApi>({
        getActivePlan: async () => planOfType(planType),
      }),
      organizations: createApiFixture<OrganizationApi>({
        findMembersWithDepartments: async () => [],
      }),
      permissions: createApiFixture<AuthzApi>(personalProjectsAuthz({ personal, closed, looks })),
      scim: createApiFixture<ScimApi>(),
      featureFlags: createApiFixture<FeatureFlagApi>(),
      traces: createApiFixture<TraceApi>({ findAgentsSeen: async () => [] }),
      apiKeys: createApiFixture<ApiKeyApi>(),
      gateway: createApiFixture<GatewayApi>(),
      enterpriseGateway: createApiFixture<EnterpriseGatewayApi>(),
      modelProviders: createApiFixture<ModelProviderApi>(),
      users: createApiFixture<UserApi>(),
      auditLog: createApiFixture<AuditLogApi>(),
      logs: createApiFixture<LogApi>(),
      metrics: createApiFixture<MetricApi>(),
      retention: createApiFixture<DataRetentionApi>(),
    },
    resources: new ResourceScope(),
    secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
  });

  const runtime = createRestRuntime({
    audit: { record: () => {} },
    authorization: restTestAuthorization(),
    entitlements: { holds: async () => planType === "ENTERPRISE" },
    identity: {
      authenticate: ({ request, permission }) => {
        if (request.headers.get("Authorization") !== `Bearer ${KEY}`) {
          throw new TestCredentialError();
        }
        if (!grants.includes(permission)) throw new TestKeyPermissionError();
        recordOrganizationCredential(request, {
          type: "apiKey-org",
          apiKeyId: request.headers.get("X-Test-Key") ?? "key-service",
          userId: null,
          organizationId: ORG,
        });
        return { actor: null, scope: { tier: "organization", id: ORG } as const };
      },
    },
  });
  const hono = runtime.mount(agentRegistryRest.router(), {
    app: () => app,
    credential: "organization",
    onError: canonicalErrorResponse,
  });

  /** Seeds entries as a reconcile at `at` would write them. */
  const seed = (names: string[], at: string) =>
    repositories.agentRegistry.applyChanges({
      organizationId: ORG,
      plan: (stored) =>
        planRegistryChanges({
          stored,
          drafts: [
            ...stored.map((row) => ({ ...draft(row.entry.name), sourceKey: row.sourceKey })),
            ...names.map(draft),
          ],
          now: Temporal.Instant.from(at),
          newId: (() => {
            let next = 0;
            return () => `${names[0] ?? "x"}-${at}-${++next}`;
          })(),
        }),
      baselineAt: Temporal.Instant.from(at),
    });

  /** `as` is the API key the door resolves; a key with no user unless a test names one. */
  const get = (path: string, as = "key-service") =>
    hono.request(path, { headers: { Authorization: `Bearer ${KEY}`, "X-Test-Key": as } });
  const post = (path: string, body: unknown, as = "key-service") =>
    hono.request(path, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${KEY}`,
        "Content-Type": "application/json",
        "X-Test-Key": as,
      },
      body: JSON.stringify(body),
    });

  const put = (path: string, body: unknown) =>
    hono.request(path, {
      method: "PUT",
      headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  /** Seeds one entry per posture, as a reconcile would write them. */
  const seedPostures = () =>
    repositories.agentRegistry.applyChanges({
      organizationId: ORG,
      plan: (stored) => {
        let next = 0;
        return planRegistryChanges({
          stored,
          drafts: [
            draft("governed-bot"),
            { ...draft("shadow-bot"), source: "traffic", management: "observed", shadow: true },
            { ...draft("dormant-bot"), dormant: true },
          ],
          now: Temporal.Instant.from("2026-11-10T00:00:00Z"),
          newId: () => `posture-${++next}`,
        });
      },
      baselineAt: Temporal.Instant.from("2026-11-10T00:00:00Z"),
    });

  return { app, repositories, seed, seedPostures, get, post, put };
}

describe("the agent registry REST family", () => {
  describe("given three entries", () => {
    /** @scenario The registry lists the organisation's entries a page at a time */
    it("pages them with a cursor", async () => {
      const { seed, get } = await buildApi();
      await seed(["alpha", "beta", "gamma"], "2026-11-10T00:00:00Z");

      const first = await get("/api/governance/registry/agents?limit=2");
      const firstBody = (await first.json()) as { data: unknown[]; next_cursor: string | null };
      expect(first.status).toBe(200);
      expect(firstBody.data).toHaveLength(2);
      expect(firstBody.next_cursor).not.toBeNull();

      const second = await get(
        `/api/governance/registry/agents?limit=2&cursor=${firstBody.next_cursor}`,
      );
      const secondBody = (await second.json()) as {
        data: { name: string }[];
        next_cursor: string | null;
      };
      expect(secondBody.data.map((entry) => entry.name)).toEqual(["gamma"]);
      expect(secondBody.next_cursor).toBeNull();
    });
  });

  describe("given entries updated on different days", () => {
    /** @scenario The registry filters entries updated since an instant */
    it("returns only those changed since the instant", async () => {
      const { seed, get } = await buildApi();
      await seed(["yesterday"], "2026-11-12T10:00:00Z");
      await seed(["today"], "2026-11-13T10:00:00Z");

      const response = await get(
        "/api/governance/registry/agents?updated_since=2026-11-13T06:00:00Z",
      );
      const body = (await response.json()) as { data: { name: string }[] };

      expect(body.data.map((entry) => entry.name)).toEqual(["today"]);
    });
  });

  describe("given an id the organisation does not hold", () => {
    /** @scenario An unknown registry id is a 404 */
    it("answers 404 agent_registry_entry_not_found", async () => {
      const { get } = await buildApi();

      const response = await get("/api/governance/registry/agents/unknown");
      const body = (await response.json()) as { code: string };

      expect(response.status).toBe(404);
      expect(body.code).toBe("agent_registry_entry_not_found");
    });
  });

  describe("given three appended events", () => {
    /** @scenario The event feed is read after a cursor in order */
    it("returns the events after the cursor in order", async () => {
      const { seed, get } = await buildApi();
      await seed(["one"], "2026-11-10T00:00:00Z");
      await seed(["two"], "2026-11-11T00:00:00Z");
      await seed(["three"], "2026-11-12T00:00:00Z");

      const all = (await (await get("/api/governance/registry/events")).json()) as {
        data: { sequence: string; agent: { name: string } }[];
      };
      const after = (await (
        await get(`/api/governance/registry/events?cursor=${all.data[0]?.sequence}`)
      ).json()) as { data: { agent: { name: string } }[] };

      expect(all.data).toHaveLength(3);
      expect(after.data.map((event) => event.agent.name)).toEqual(["two", "three"]);
    });
  });

  describe("given an event cursor past the signed 64-bit range", () => {
    /** @scenario An event cursor past the sequence range is refused */
    it("answers 422 validation_error", async () => {
      const { get } = await buildApi();

      const response = await get("/api/governance/registry/events?cursor=99999999999999999999");
      const body = (await response.json()) as { code: string };

      expect(response.status).toBe(422);
      expect(body.code).toBe("validation_error");
    });
  });

  describe("given the registry holds an agent", () => {
    /** @scenario The ARD manifest, ARD search and the JSON schemas are served through the registry door */
    it("serves the manifest, finds the agent by search and describes an entry and an event", async () => {
      const { seed, get, post } = await buildApi();
      await seed(["planner"], "2026-11-10T00:00:00Z");

      const manifest = await get("/api/governance/registry/ard.json");
      const manifestBody = (await manifest.json()) as {
        specVersion: string;
        entries: { displayName: string }[];
      };
      const search = await post("/api/governance/registry/ard/search", {
        query: { text: "planner" },
      });
      const searchBody = (await search.json()) as { results: { displayName: string }[] };
      const schema = await get("/api/governance/registry/schema");
      const schemaBody = (await schema.json()) as { entry: { type: string }; event: unknown };

      expect(manifest.status).toBe(200);
      expect(manifestBody.specVersion).toBe("0.91");
      expect(manifestBody.entries.map((entry) => entry.displayName)).toEqual(["planner"]);
      expect(search.status).toBe(200);
      expect(searchBody.results.map((result) => result.displayName)).toEqual(["planner"]);
      expect(schema.status).toBe(200);
      expect(schemaBody.entry.type).toBe("object");
      expect(schemaBody.event).toBeDefined();
    });
  });

  describe("given a key without governance:view", () => {
    /** @scenario A key without governance:view is refused */
    it("answers 403", async () => {
      const { get } = await buildApi({ grants: [] });

      const response = await get("/api/governance/registry/agents");

      expect(response.status).toBe(403);
    });
  });

  describe("given an organisation below the Enterprise plan", () => {
    /** @scenario The registry routes refuse an organisation below the Enterprise plan */
    it("answers 402 enterprise_plan_required naming AGENT_REGISTRY on every route", async () => {
      const { get, post } = await buildApi({ planType: "LAUNCH" });

      const answers = await Promise.all([
        get("/api/governance/registry/agents"),
        get("/api/governance/registry/agents/agent-1"),
        get("/api/governance/registry/agents/agent-1/versions"),
        get("/api/governance/registry/events"),
        get("/api/governance/registry/schema"),
        get("/api/governance/registry/ard.json"),
        post("/api/governance/registry/ard/search", { query: { text: "agent" } }),
      ]);

      for (const answer of answers) {
        expect(answer.status).toBe(402);
        expect(await answer.json()).toMatchObject({
          code: "enterprise_plan_required",
          meta: { feature: "AGENT_REGISTRY" },
        });
      }
    });

    /** @scenario An organisation below the Enterprise plan is never reconciled */
    it("leaves the registry empty when the agent module records a change", async () => {
      const { app, repositories } = await buildApi({ planType: "LAUNCH" });

      await app.reconcileAgentRegistryForProject({ projectId: "project-1" });

      await expect(
        repositories.agentRegistry.findEntries({ organizationId: ORG, limit: 100 }),
      ).resolves.toEqual([]);
    });
  });

  describe("given the agent module recorded a change in a project", () => {
    it("reconciles the project's organisation into the registry", async () => {
      const { app, repositories } = await buildApi();

      await app.reconcileAgentRegistryForProject({ projectId: "project-1" });

      const entries = await repositories.agentRegistry.findEntries({
        organizationId: ORG,
        limit: 100,
      });
      expect(entries.map((entry) => entry.name)).toEqual(["Field agent"]);
    });
  });

  describe("given a governed, a shadow and a dormant entry", () => {
    /** @scenario "The registry list filters by posture" */
    it("returns only the entries of the asked posture", async () => {
      const { seedPostures, get } = await buildApi();
      await seedPostures();

      const answers = await Promise.all(
        ["dormant", "shadow", "governed"].map(async (posture) => {
          const response = await get(`/api/governance/registry/agents?posture=${posture}`);
          const body = (await response.json()) as { data: { name: string; posture: string }[] };
          return body.data.map((entry) => [entry.name, entry.posture]);
        }),
      );

      expect(answers).toEqual([
        [["dormant-bot", "dormant"]],
        [["shadow-bot", "shadow"]],
        [["governed-bot", "governed"]],
      ]);
    });
  });

  describe("given an organisation that never set a dormancy window", () => {
    /** @scenario "The dormancy window is read and saved per organisation" */
    it("reads 30 days, then the 14 days the admin saved", async () => {
      const { get, put } = await buildApi({
        grants: ["governance:view", "ingestionSources:manage"],
      });

      const before = await get("/api/governance/registry/settings");
      expect(before.status).toBe(200);
      expect(await before.json()).toEqual({ data: { dormant_after_days: 30 } });

      const saved = await put("/api/governance/registry/settings", { dormant_after_days: 14 });
      expect(saved.status).toBe(200);

      const after = await get("/api/governance/registry/settings");
      expect(await after.json()).toEqual({ data: { dormant_after_days: 14 } });
    });
  });

  describe("when an admin saves a dormancy window of 0 days", () => {
    /** @scenario "A dormancy window outside 1 to 365 days is refused" */
    it("refuses it as a validation error and keeps 30 days", async () => {
      const { get, put } = await buildApi({
        grants: ["governance:view", "ingestionSources:manage"],
      });

      const refused = await put("/api/governance/registry/settings", { dormant_after_days: 0 });
      const body = (await refused.json()) as { code: string };

      expect(refused.status).toBe(422);
      expect(body.code).toBe("validation_error");
      expect(await (await get("/api/governance/registry/settings")).json()).toEqual({
        data: { dormant_after_days: 30 },
      });
    });
  });

  describe("given a member holding only governance:view", () => {
    /** @scenario "Saving the dormancy window needs ingestionSources:manage" */
    it("refuses the save as forbidden", async () => {
      const { put } = await buildApi({ grants: ["governance:view"] });

      const refused = await put("/api/governance/registry/settings", { dormant_after_days: 14 });
      const body = (await refused.json()) as { code: string };

      expect(refused.status).toBe(403);
      expect(body.code).toBe("forbidden");
    });
  });

  describe("given an agent of Olive's personal project", () => {
    const REGISTRY = "/api/governance/registry";
    const SECRET = "heron lands at noon";
    const DETAILS = {
      description: `Says when the ${SECRET}`,
      instructions: `Say when the ${SECRET}.`,
      model: { provider: "openai", model: "gpt-5-mini", parameters: { temperature: 0.2 } },
      labels: { bird: "heron" },
      endpoints: [{ kind: "invoke" as const, url: "https://heron.acme.test", protocol: "https" }],
      capabilities: ["signature", "find_heron"],
      tools: [{ name: "find_heron", description: SECRET, input_schema: {}, output_schema: null }],
    };
    const BLANK = {
      description: null,
      instructions: null,
      model: null,
      labels: {},
      endpoints: [],
      capabilities: ["signature"],
      tools: [],
    };

    async function registryOf({ closed }: { closed: boolean }) {
      const looks: RecordedLooks = [];
      const api = await buildApi({ closed, personal: { "project-olive": ["key-olive"] }, looks });
      let next = 0;
      await api.repositories.agentRegistry.applyChanges({
        organizationId: ORG,
        plan: (stored) =>
          planRegistryChanges({
            stored,
            drafts: [
              draft("shop-helper"),
              {
                ...draft("heron-watcher"),
                ...DETAILS,
                project_id: "project-olive",
                owner: { user_id: "olive", name: "Olive" },
              },
            ],
            now: Temporal.Instant.from("2026-11-10T00:00:00Z"),
            newId: () => `private-${++next}`,
          }),
        baselineAt: Temporal.Instant.from("2026-11-10T00:00:00Z"),
      });
      const entries = await api.repositories.agentRegistry.findEntries({
        organizationId: ORG,
        limit: 10,
      });
      const olives = entries.find(({ name }) => name === "heron-watcher");
      if (!olives) throw new Error("no entry for Olive's agent");
      const reads = [
        `${REGISTRY}/agents`,
        `${REGISTRY}/agents/${olives.id}`,
        `${REGISTRY}/agents/${olives.id}/versions`,
        `${REGISTRY}/events`,
        `${REGISTRY}/ard.json`,
      ];
      const readAs = (key: string) =>
        Promise.all(reads.map(async (path) => (await api.get(path, key)).text()));
      return { ...api, olives, readAs, looks };
    }

    /** @scenario "PP09 The registry shows that a private agent exists, and not what it does" */
    it.each(["key-adam", "key-ada", "key-fay", "key-made-for-olive", "key-service"])(
      "shows %s its name, owner and status in every read once closed, and no details",
      async (key) => {
        const { get, olives, readAs } = await registryOf({ closed: true });

        for (const answer of await readAs(key)) {
          expect(answer).toContain("heron-watcher");
          expect(answer).toContain('"owner":{"user_id":"olive","name":"Olive"}');
          expect(answer).toContain('"status":"active"');
          for (const detail of [SECRET, "gpt-5-mini", "find_heron", "heron.acme.test", '"bird"']) {
            expect(answer).not.toContain(detail);
          }
        }
        const { data } = (await (await get(`${REGISTRY}/agents/${olives.id}`, key)).json()) as {
          data: unknown;
        };
        expect(data).toEqual({ ...olives, ...BLANK });
      },
    );

    /** @scenario "PP09 The registry shows that a private agent exists, and not what it does" */
    it("finds nothing for a word of its instructions once closed", async () => {
      const { post } = await registryOf({ closed: true });

      const response = await post(`${REGISTRY}/ard/search`, { query: { text: "noon" } });

      expect(await response.json()).toEqual({ results: [] });
    });

    /** @scenario "PP09 The registry shows that a private agent exists, and not what it does" */
    it("shows Olive's own key the whole entry once closed", async () => {
      const { get, olives } = await registryOf({ closed: true });

      const response = await get(`${REGISTRY}/agents/${olives.id}`, "key-olive");

      expect(await response.json()).toEqual({ data: olives });
      expect(olives.instructions).toContain(SECRET);
    });

    /** @scenario "PP41c With overseer access on, an overseer reads each of them whole, and a webhook carries none" */
    it("shows an admin's own key every detail with overseer access on", async () => {
      const { readAs } = await registryOf({ closed: false });

      for (const answer of await readAs("key-adam")) expect(answer).toContain(SECRET);
    });

    /** @scenario "PP41c With overseer access on, an overseer reads each of them whole, and a webhook carries none" */
    it.each(["key-fay", "key-service"])(
      "still shows %s no detail with overseer access on",
      async (key) => {
        const { readAs } = await registryOf({ closed: false });

        for (const answer of await readAs(key)) expect(answer).not.toContain(SECRET);
      },
    );

    /** @scenario "PP18i What an organisation-wide read shows from inside is recorded" */
    it("records a look into her project for each read that shows its details, naming the key", async () => {
      const { post, readAs, looks } = await registryOf({ closed: false });

      const answers = await readAs("key-adam");
      await post(`${REGISTRY}/ard/search`, { query: { text: "noon" } }, "key-adam");

      expect(looks).toHaveLength(answers.length + 1);
      for (const look of looks) {
        expect(look).toMatchObject({
          organizationId: ORG,
          principal: { type: "apiKey", id: "key-adam" },
          permission: "project:view",
          impersonatorId: null,
        });
        expect(look.projectIds).toContain("project-olive");
      }
    });

    /** @scenario "PP18i What an organisation-wide read shows from inside is recorded" */
    it("records no look into her project for a read that hides its details", async () => {
      const { readAs, looks } = await registryOf({ closed: false });

      await readAs("key-fay");

      expect(looks.flatMap(({ projectIds }) => projectIds)).not.toContain("project-olive");
    });
  });
});
