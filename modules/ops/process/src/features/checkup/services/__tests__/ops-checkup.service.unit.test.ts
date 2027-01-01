import { createHash, createHmac } from "node:crypto";

/**
 * The checkup's facts, each answered by the module that owns it.
 * Spec: specs/self-hosting/checkup/checkup.feature
 */
import type { CreateApiKeyInput, MintRunKeyInput } from "@langwatch/api-key-contract";
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import type { GatewayDeploymentAddresses } from "@langwatch/gateway-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { OpsServerConfig } from "@langwatch/ops-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { Project } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { beforeEach, describe, expect, it } from "vitest";

import { MemoryCheckupProbeChannel } from "../../../../channels/memory/memory.checkup-probe.channel.ts";
import { MemoryUsageReportChannel } from "../../../../channels/memory/memory.usage-report.channel.ts";
import { MemoryCloudLatestReleaseRepository } from "../../../../repositories/memory/memory.cloud-latest-release.repository.ts";
import { MemoryCloudNoticeRepository } from "../../../../repositories/memory/memory.cloud-notice.repository.ts";
import {
  MemoryClickHouseHealthRepository,
  MemoryPostgresHealthRepository,
  MemoryRedisHealthRepository,
} from "../../../../repositories/memory/memory.datastore-health.repository.ts";
import { MemoryOpsStore } from "../../../../repositories/memory/memory.ops.store.ts";
import { ledgerOf, stepOf } from "../../../../services/__tests__/support/upgrade-ledger.ts";
import { UsageReportWorld } from "../../../../services/__tests__/support/usage-report-peers.ts";
import { OpsCheckupService } from "../ops-checkup.service.ts";

const CONFIG: OpsServerConfig = {
  apiKey: undefined,
  clickhouseOpsUrl: undefined,
  clickhouseCluster: undefined,
  clickhouseOpsPasswordFile: undefined,
  systemMigrationsTenantConcurrency: void 0,
  usageStats: { disabled: false, installMethod: undefined, chartVersion: undefined },
  collectClickHouseBackupMetrics: true,
  noticesDisabled: false,
  upgradeDiagnosticsAutoSendDisabled: false,
  productAnalytics: { key: undefined, host: undefined },
  grafana: { baseUrl: undefined, tempoDatasourceUid: undefined, lokiDatasourceUid: undefined },
  bugReportSlackChannel: undefined,
  slackApiBase: "https://slack.com/api",
  cloudOps: false,
  adminEmails: [],
  nodeEnvironment: "production",
  isSaas: false,
  publicBaseUrl: "https://langwatch.acme.test",
  serviceVersion: "3.17.0",
  otelResourceAttributes: undefined,
};

const PROJECT: Project = {
  id: "project-1",
  name: "Chatbot",
  slug: "chatbot",
  apiKey: "sk-lw-test",
  lwqlKey: "lwql-test",
  teamId: "team-1",
  language: "python",
  framework: "openai",
  kind: "application",
  firstMessage: true,
  integrated: true,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
  userLinkTemplate: null,
  traceSharingEnabled: false,
  presenceEnabled: false,
  s3Endpoint: null,
  s3AccessKeyId: null,
  s3SecretAccessKey: null,
  s3Bucket: null,
  archivedAt: null,
  isPersonal: false,
  ownerUserId: null,
  personalFeatures: {},
  departmentId: null,
  langyEgressAllowlist: null,
  lastCodingAgentSessionAt: null,
  lastCodingAgentPullRequestAt: null,
};

let datastores: {
  postgres: MemoryPostgresHealthRepository;
  clickhouse: MemoryClickHouseHealthRepository;
  redis: MemoryRedisHealthRepository;
};
let world: UsageReportWorld;
let probedProjects: string[];
let provisionable: boolean[];
let probes: MemoryCheckupProbeChannel;
let mintedKeys: MintRunKeyInput[];
let checkupProjectIds: string[];
let createdKeys: CreateApiKeyInput[];
let gatewayAddresses: GatewayDeploymentAddresses;
let gatewayInternalSecret: string | undefined;
let upgrade: ReturnType<typeof ledgerOf>;

function checkup() {
  return service().checkupFor({ organizationId: "org-1", requestedBy: "user-1" });
}

function service() {
  return OpsCheckupService.create({
    facts: {
      isSaas: false,
      serviceVersion: "3.17.0",
      publicBaseUrl: "https://langwatch.acme.test",
      nodeEnvironment: "production",
      processRole: "web",
    },
    config: CONFIG,
    peers: {
      ...world.peers(),
      organizationDirectory: createApiFixture<OrganizationApi>({
        listAllIds: async () => ({ ids: ["org-1"], next: null }),
        checkSignUpScreeningGatewayKeys: async () => ({
          modelRequested: false,
          keys: { signUps: "not_set", companies: "not_set" },
        }),
      }),
      instantEvals: {
        ...world.peers().instantEvals,
        getSelfHostedJudgeAccess: async () => "available",
      },
      licensing: createApiFixture<LicensingApi>({
        findInstanceIdentity: async () => [],
        getConnectServiceAccess: async () => "available",
        getConnectDeployment: async () => ({
          permitted: true,
          connected: false,
          licenseEndpoint: "https://connect.langwatch.ai",
          gatewayEndpoint: "https://gateway.langwatch.ai",
          licenseKeySource: "embedded",
          licenseKeyFingerprint: "0123456789abcdef",
          licenseId: null,
          licenseVerified: null,
        }),
      }),
      providerTests: createApiFixture<ModelProviderApi>(),
      projectDirectory: {
        listByOrganization: async ({ page, limit }) => ({
          data: [PROJECT],
          pagination: { page, limit, total: 1 },
        }),
        findInternalIds: async () => checkupProjectIds,
        getOrganizationId: async () => "org-system",
      },
      mail: {
        getMailDelivery: async () => ({
          provider: "smtp",
          smtpConfigured: true,
          smtpSendsCredentials: false,
          misconfigured: false,
        }),
        verifySmtp: async () => {
          throw new Error("535 authentication failed");
        },
      },
      storage: {
        getStorageDestination: async () => ({ kind: "s3", bucket: "langwatch-objects" }),
        probeStorage: async ({ projectId }) => {
          probedProjects.push(projectId);
        },
      },
      lwql: { findAppFunctionsProvisionable: async () => provisionable },
      gateway: { ...world.peers().gateway, getDeploymentAddresses: () => gatewayAddresses },
      apiKeys: {
        mintRunKey: async (input) => {
          mintedKeys.push(input);
          return "sk-lw-canary";
        },
        create: async (input) => {
          createdKeys.push(input);
          return createApiFixture<{ token: string; apiKey: never }>({ token: "sk-lw-checkup" });
        },
      },
    },
    repositories: {
      ...datastores,
      upgradeLedger: { findStatus: upgrade.status, findSteps: upgrade.listSteps },
      cloudLatestRelease: MemoryCloudLatestReleaseRepository.create({
        store: MemoryOpsStore.create(),
      }),
      cloudNotices: MemoryCloudNoticeRepository.create({ store: MemoryOpsStore.create() }),
    },
    channels: {
      usageReport: MemoryUsageReportChannel.create(),
      probes,
    },
    gatewayInternalSecret,
  });
}

async function verdictOf(id: string) {
  const { rows } = await checkup().cheap();
  return rows.find((row) => row.id === id)?.verdict;
}

beforeEach(() => {
  datastores = {
    postgres: MemoryPostgresHealthRepository.create(),
    clickhouse: MemoryClickHouseHealthRepository.create(),
    redis: MemoryRedisHealthRepository.create(),
  };
  world = UsageReportWorld.create();
  probedProjects = [];
  provisionable = [true];
  probes = MemoryCheckupProbeChannel.create();
  mintedKeys = [];
  checkupProjectIds = ["project-checkup"];
  createdKeys = [];
  gatewayAddresses = {
    baseUrl: void 0,
    publicUrl: void 0,
    expectedControlPlaneUrl: "https://langwatch.acme.test",
  };
  gatewayInternalSecret = "gateway-internal-test-secret";
  upgrade = ledgerOf([]);
});

describe("OpsCheckupService", () => {
  describe("given the upgrade ledger holds a blocking step that is not done", () => {
    /** @scenario "The migration rows read the upgrade ledger" */
    it("refuses the migrations row of that engine, names the step and the upgrade", async () => {
      upgrade = ledgerOf([
        stepOf({ id: "prisma:20260101000000_add", status: "pending" }),
        stepOf({ id: "clickhouse:00002", kind: "clickhouse-schema", status: "failed" }),
      ]);

      const [postgres, clickhouse] = await Promise.all([
        verdictOf("postgres_migrations"),
        verdictOf("clickhouse_migrations"),
      ]);

      expect(postgres).toMatchObject({
        outcome: "refused",
        code: "checkup_postgres_migrations_pending",
        detail: expect.stringContaining("prisma:20260101000000_add"),
        fix: expect.stringMatching(/pnpm task upgrade.*\/ops\/upgrades/),
      });
      expect(clickhouse).toMatchObject({
        outcome: "refused",
        code: "checkup_clickhouse_migration_failed",
      });
      expect(clickhouse?.detail).toContain("clickhouse:00002");
    });
  });

  describe("given every blocking step in the upgrade ledger is done", () => {
    it("verifies both migration rows", async () => {
      upgrade = ledgerOf([
        stepOf({ id: "prisma:20260101000000_add" }),
        stepOf({ id: "clickhouse:00002", kind: "clickhouse-schema" }),
      ]);

      await expect(verdictOf("postgres_migrations")).resolves.toMatchObject({
        outcome: "verified",
      });
      await expect(verdictOf("clickhouse_migrations")).resolves.toMatchObject({
        outcome: "verified",
      });
    });
  });

  describe("given ClickHouse did not answer the provisioning probe", () => {
    it("reads LangWatchQL's functions as not checked", async () => {
      provisionable = [];

      await expect(verdictOf("lwql")).resolves.toMatchObject({ outcome: "unchecked" });
    });
  });

  describe("given the oldest project writes to S3", () => {
    /** @scenario "The storage probe writes into the checkup project" */
    it("names the bucket, and the write probe writes for the checkup project", async () => {
      await expect(verdictOf("storage")).resolves.toMatchObject({
        outcome: "verified",
        detail: "Stored objects go to S3 bucket langwatch-objects.",
      });

      const { rows } = await checkup().explicit({ checks: ["storage_probe"] });

      expect(rows.find((row) => row.id === "storage_probe")?.verdict.outcome).toBe("verified");
      expect(probedProjects).toEqual(["project-checkup"]);
    });
  });

  describe("given a trace canary runs in the hidden checkup project", () => {
    /** @scenario "A checkup canary runs with a minimal key of its own, never the project key" */
    it("sends with a key of its own on the checkup project, never a customer project", async () => {
      await checkup().explicit({ checks: ["canary_collector"] });

      expect(mintedKeys).toEqual([]);
      expect(createdKeys.map(({ userId, bindings }) => ({ userId, bindings }))).toEqual([
        {
          userId: null,
          bindings: [{ role: "CUSTOM", scopeType: "PROJECT", scopeId: "project-checkup" }],
        },
      ]);
    });

    /** @scenario "The canary key is short-lived and holds only the trace permissions" */
    it("names the key, holds the two trace permissions and expires in 5 minutes", async () => {
      const before = Date.now();
      await checkup().explicit({ checks: ["canary_processor"] });

      const [key] = createdKeys;
      expect(key).toMatchObject({
        name: "Checkup canary",
        isSystemManaged: true,
        organizationId: "org-system",
        permissionMode: "restricted",
        permissions: ["traces:create", "traces:view"],
      });
      const expiresInMs = (key?.expiresAt?.getTime() ?? 0) - before;
      expect(expiresInMs).toBeGreaterThanOrEqual(5 * 60_000);
      expect(expiresInMs).toBeLessThan(5 * 60_000 + 10_000);
    });
  });

  describe("given a canary that reaches what a customer configured", () => {
    it("keeps the oldest customer project and its minimal run key", async () => {
      await checkup().explicit({ checks: ["canary_evaluations"] });

      expect(createdKeys).toEqual([]);
      expect(mintedKeys).toEqual([
        { userId: null, projectId: "project-1", permissions: ["evaluations:manage"] },
      ]);
    });
  });

  describe("given the checkup project's migration step has not run yet", () => {
    /** @scenario "Running the checkup never creates the hidden project" */
    it("mints no key and writes no probe object anywhere", async () => {
      checkupProjectIds = [];

      const { rows } = await checkup().explicit({
        checks: ["canary_collector", "storage_probe"],
      });

      expect(mintedKeys).toEqual([]);
      expect(createdKeys).toEqual([]);
      expect(probedProjects).toEqual([]);
      expect(rows.find((row) => row.id === "storage_probe")?.verdict.outcome).not.toBe("verified");
    });

    /** @scenario "A checkup project that is not set up reads as not set up, with no command that does nothing" */
    it("shows the storage write and the canaries as not set up, never as a failure", async () => {
      checkupProjectIds = [];

      const { rows } = await checkup().explicit({
        checks: ["canary_collector", "storage_probe"],
      });

      for (const id of ["canary_collector", "storage_probe"]) {
        const verdict = rows.find((row) => row.id === id)?.verdict;
        expect(verdict).toMatchObject({
          outcome: "unchecked",
          detail: expect.stringContaining("Not set up yet"),
          fix: expect.stringContaining("no command does"),
        });
        expect(JSON.stringify(verdict)).not.toContain("ops:checkup-canary-project");
        expect(JSON.stringify(verdict)).not.toContain("pnpm task");
      }
    });
  });

  describe("given mail goes through an SMTP relay that refuses the login", () => {
    it("names the gateway, and the connection check carries the refusal", async () => {
      await expect(verdictOf("email")).resolves.toMatchObject({
        outcome: "verified",
        detail: "Email goes through smtp.",
      });

      const { rows } = await checkup().explicit({ checks: ["smtp_verify"] });

      expect(rows.find((row) => row.id === "smtp_verify")?.verdict).toMatchObject({
        outcome: "refused",
      });
    });
  });

  describe("given the usage report names whether a gateway is configured", () => {
    /** @scenario "The usage report says whether an AI Gateway is configured" */
    it("reports false without a gateway address and true with one", async () => {
      const without = await service().usageReports.preview();
      gatewayAddresses = { ...gatewayAddresses, baseUrl: "http://gateway:5563" };
      const withGateway = await service().usageReports.preview();

      expect(without.payload.gateway_configured).toBe(false);
      expect(withGateway.payload.gateway_configured).toBe(true);
    });
  });

  describe("given the gateway address the gateway module answers", () => {
    it("reads the gateway as not checked where none is configured", async () => {
      await expect(verdictOf("gateway")).resolves.toMatchObject({ outcome: "unchecked" });
    });

    it("verifies a gateway whose health route answers", async () => {
      gatewayAddresses = { ...gatewayAddresses, baseUrl: "http://gateway:5563" };

      await expect(verdictOf("gateway")).resolves.toMatchObject({ outcome: "verified" });
      expect(probes.asked).toContain("http://gateway:5563/healthz");
    });

    it("refuses a gateway that reports another install as its control plane", async () => {
      gatewayAddresses = { ...gatewayAddresses, baseUrl: "http://gateway:5563" };
      probes.answers.set("http://gateway:5563/internal/control-plane", {
        status: 200,
        body: { control_plane_base_url: "https://someone-else.test" },
      });

      const { rows } = await checkup().explicit({ checks: ["gateway_control_plane"] });

      expect(rows.find((row) => row.id === "gateway_control_plane")?.verdict).toMatchObject({
        outcome: "refused",
        code: "checkup_gateway_control_plane_mismatch",
      });
    });

    /** @scenario "The control plane check asks the gateway on its signed internal route" */
    it("signs the control-plane GET with the gateway's internal secret", async () => {
      gatewayAddresses = { ...gatewayAddresses, baseUrl: "http://gateway:5563" };

      await checkup().explicit({ checks: ["gateway_control_plane"] });

      const sent = probes.gets.find(
        ({ url }) => url === "http://gateway:5563/internal/control-plane",
      );
      const timestamp = sent?.headers["X-LangWatch-Gateway-Timestamp"] ?? "";
      const emptyBodyHash = createHash("sha256").update("").digest("hex");
      expect(sent?.headers["X-LangWatch-Gateway-Signature"]).toBe(
        createHmac("sha256", "gateway-internal-test-secret")
          .update(`GET\n/internal/control-plane\n${timestamp}\n${emptyBodyHash}`)
          .digest("hex"),
      );
      expect(Math.abs(Number(timestamp) - Date.now() / 1000)).toBeLessThan(300);
    });

    describe("when this app holds no gateway internal secret", () => {
      /** @scenario "The control plane check is not checked when the app holds no gateway internal secret" */
      it("leaves the control-plane row unchecked and asks the gateway nothing", async () => {
        gatewayAddresses = { ...gatewayAddresses, baseUrl: "http://gateway:5563" };
        gatewayInternalSecret = undefined;

        const { rows } = await checkup().explicit({ checks: ["gateway_control_plane"] });

        expect(rows.find((row) => row.id === "gateway_control_plane")?.verdict).toMatchObject({
          outcome: "unchecked",
          detail: expect.stringContaining("LW_GATEWAY_INTERNAL_SECRET"),
        });
        expect(probes.asked).not.toContain("http://gateway:5563/internal/control-plane");
      });
    });
  });
});
