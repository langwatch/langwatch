/**
 * The three gateway spend datasets read by a real ClickHouse as the restricted identity, over the
 * shipped migrations and views: each reader's run leaves out the rows of the keys and budgets the
 * gateway names for them, and a failed lookup refuses the run.
 * @see specs/lwql/gateway-personal-usage.feature
 * @vitest-environment node
 */
import {
  LangWatchQLUnavailableError,
  type LangWatchQLProtections,
} from "@langwatch/analytics-contract";
import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type DataPrivacyApi,
} from "@langwatch/data-privacy-contract";
import type {
  GatewayApi,
  GatewayBudgetReader,
  GatewayHiddenPersonalUsage,
} from "@langwatch/gateway-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIT_EVERY_PLACEMENT,
  TEST_RUN_TELEMETRY,
} from "../../app/__tests__/analytics.fixture.ts";
import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import {
  authzGranting,
  EVERY_CATALOGUE_PERMISSION,
} from "../../services/__tests__/lwql-catalogue-access.fixture.ts";
import { LangWatchQLPersonalUsageService } from "../../services/langwatch-ql-personal-usage.service.ts";
import { LangWatchQLService } from "../../services/langwatch-ql.service.ts";
import { WorkbenchProtectionsService } from "../../services/workbench-protections.service.ts";
import {
  type LangWatchQLClickHouseHarness,
  startLangWatchQLClickHouse,
} from "./lwql-clickhouse-harness.ts";

const viewProvisioning = LangWatchQLViewProvisioningService.create();
const VIEWS = ["gateway_request_spend", "gateway_budget_ledger", "gateway_budget_totals"];
const AT = "2026-06-10 09:00:00.000";

/** Each request, the key it ran on, and the budgets it was charged to. */
const REQUESTS = [
  { id: "req-shared", key: "vk-shared", budgets: ["bdg-org"] },
  { id: "req-ana", key: "vk-ana", budgets: ["bdg-org", "bdg-ana"] },
  { id: "req-ben", key: "vk-ben", budgets: ["bdg-org", "bdg-ben"] },
];

/**
 * What the gateway leaves out for each member: ana and ben each hold a personal key with its own
 * budget, carl holds none, and dora holds virtualKeys:viewOtherPersonal at the organization.
 */
const HIDDEN_FROM: Readonly<Record<string, GatewayHiddenPersonalUsage>> = {
  "usr-ana": { virtualKeyIds: ["vk-ben"], budgetIds: ["bdg-ben"] },
  "usr-carl": { virtualKeyIds: ["vk-ana", "vk-ben"], budgetIds: ["bdg-ana", "bdg-ben"] },
  "usr-dora": { virtualKeyIds: [], budgetIds: [] },
};

/** What the gateway leaves out for a reader naming no person: every personal key and budget. */
const HIDDEN_FROM_NO_ONE: GatewayHiddenPersonalUsage = {
  virtualKeyIds: ["vk-ana", "vk-ben"],
  budgetIds: ["bdg-ana", "bdg-ben"],
};

/** An API key acting for no user, holding no virtualKeys:viewOtherPersonal. */
const UNOWNED_KEY_ID = "key-unowned";

/** The person a reader names, as the gateway reads it; null for no one. */
function personOf(reader: GatewayBudgetReader): string | null {
  return reader.kind === "member" || reader.kind === "apiKey" ? reader.userId : null;
}

/** A read's row as text: its id, or `budget/key` for a ledger row. */
function rowText({ id, vk }: Readonly<Record<string, unknown>>): string {
  if (typeof id !== "string") throw new Error(`a row's id is a ${typeof id}, not a string`);
  return typeof vk === "string" ? `${id}/${vk}` : id;
}

const READ = {
  requests: "SELECT GatewayRequestId AS id FROM gateway_request_spend ORDER BY id",
  ledger:
    "SELECT DISTINCT BudgetId AS id, VirtualKeyId AS vk FROM gateway_budget_ledger " +
    "ORDER BY id, vk",
  totals: "SELECT DISTINCT BudgetId AS id FROM gateway_budget_totals ORDER BY id",
} as const;

describe("given a project's gateway spend through a shared key and two members' personal keys", () => {
  let harness: LangWatchQLClickHouseHarness;
  let executor: ClickHouseLangWatchQLExecutorRepository;
  let views: typeof LWQL_VIEW_CATALOG;
  let asked: unknown[] = [];

  /** The service with a gateway answering per person, or for no one, or failing when `outage`. */
  function serviceAsking({ outage }: { outage?: Error } = {}) {
    const gateway = createApiFixture<GatewayApi>({
      getHiddenPersonalUsage: async (input) => {
        asked.push(input);
        if (outage) throw outage;
        const person = personOf(input.reader);
        if (person === null) return HIDDEN_FROM_NO_ONE;
        const hidden = HIDDEN_FROM[person];
        if (!hidden) throw new Error(`no answer for ${person}`);
        return hidden;
      },
    });
    const projects = createApiFixture<ProjectApi>({
      findOrganizationIds: async ({ projectIds }) =>
        projectIds.map((id) => ({ id, organizationId: "org-gateway" })),
    });
    return LangWatchQLService.create({
      runTelemetry: TEST_RUN_TELEMETRY,
      placement: ADMIT_EVERY_PLACEMENT,
      executor,
      database: harness.names.database,
      views,
      personalUsage: LangWatchQLPersonalUsageService.create({ gateway, projects }),
    });
  }

  /** What `sql` answers under `protections` as the restricted identity: ids, or `budget/key`. */
  async function readWith({
    protections,
    sql,
    outage,
  }: {
    protections: LangWatchQLProtections;
    sql: string;
    outage?: Error;
  }): Promise<string[]> {
    const { tenantA } = harness;
    const result = await serviceAsking({ outage }).executeForProjects({
      projects: [{ id: tenantA.tenantId, lwqlKey: tenantA.rawSecret }],
      protections,
      sql,
    });
    return result.rows.map(rowText);
  }

  /** What `sql` answers for the member `userId`. */
  function readAs({
    userId,
    sql,
    outage,
  }: {
    userId: string;
    sql: string;
    outage?: Error;
  }): Promise<string[]> {
    const protections: LangWatchQLProtections = {
      catalogue: EVERY_CATALOGUE_PERMISSION,
      canSeeCosts: true,
      reader: { kind: "member", userId },
    };
    return readWith({ protections, sql, outage });
  }

  /**
   * The protections the query door resolves for {@link UNOWNED_KEY_ID} at the project: the
   * credential `keyCredentialFor` builds, through the real resolver over an authz granting all.
   */
  function unownedKeyProtections(): Promise<LangWatchQLProtections> {
    const projectId = harness.tenantA.tenantId;
    return WorkbenchProtectionsService.create({
      authz: authzGranting({ grants: () => true }).authz,
      dataPrivacy: createApiFixture<DataPrivacyApi>({
        getResolvedForProject: async () => PLATFORM_DEFAULT_DATA_PRIVACY,
      }),
      projects: createApiFixture<ProjectApi>({ findById: async () => null }),
    }).resolveApiKeyProtections({
      projectId,
      credential: {
        kind: "apiKey",
        apiKeyId: UNOWNED_KEY_ID,
        userId: null,
        organizationId: "org-gateway",
        projectId,
        teamId: "team-gateway",
      },
    });
  }

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({ suite: "gatewaypersonal", facts: "migrated" });
    const { names, factDatabase: facts, tenantA } = harness;
    views = LWQL_VIEW_CATALOG.filter((view) => VIEWS.includes(view.name));
    await harness.applyAsAdmin(
      viewProvisioning.setupStatements({
        names,
        sourceDatabase: facts,
        views,
        dedup: SHIPPED_LWQL_DEDUP,
      }),
    );
    await harness.applyAccessModel({ views, sourceDatabase: facts });

    await harness.admin.insert({
      table: `${facts}.gateway_spend`,
      format: "JSONEachRow",
      values: REQUESTS.map(({ id, key }) => ({
        TenantId: tenantA.tenantId,
        GatewayRequestId: id,
        OrganizationId: "org-gateway",
        VirtualKeyId: key,
        Model: "gpt-5",
        Status: "settled",
        CostNanoUSD: 1_000_000_000,
        OccurredAt: AT,
        EventTimestamp: 1,
      })),
    });
    const charges = REQUESTS.flatMap(({ id, key, budgets }) =>
      budgets.map((budgetId) => ({ id, key, budgetId })),
    );
    await harness.admin.insert({
      table: `${facts}.gateway_budget_ledger_events`,
      format: "JSONEachRow",
      values: charges.map(({ id, key, budgetId }) => ({
        TenantId: tenantA.tenantId,
        BudgetId: budgetId,
        Scope: budgetId === "bdg-org" ? "organization" : "virtual_key",
        ScopeId: budgetId === "bdg-org" ? "org-gateway" : key,
        Window: "MONTH",
        VirtualKeyId: key,
        GatewayRequestId: id,
        AmountUSD: "1.000000",
        AmountNanoUSD: 1_000_000_000,
        Model: "gpt-5",
        ProviderSlot: "primary",
        Status: "success",
        OccurredAt: AT,
        EventTimestamp: 1,
      })),
    });
    // Written beside the rollup's own view, so the totals hold each budget whatever it does.
    await harness.admin.insert({
      table: `${facts}.gateway_budget_scope_totals`,
      format: "JSONEachRow",
      values: ["bdg-org", "bdg-ana", "bdg-ben"].map((budgetId) => ({
        TenantId: tenantA.tenantId,
        Scope: "virtual_key",
        ScopeId: budgetId,
        Window: "MONTH",
        PeriodStart: "2026-06-01 00:00:00.000",
        BudgetId: budgetId,
      })),
    });

    executor = ClickHouseLangWatchQLExecutorRepository.create({
      connection: {
        ...harness.restrictedConnection(),
        database: names.database,
        tenantSetting: names.tenantSetting,
      },
    });
  }, 600_000);

  afterAll(async () => {
    await executor?.close();
    await harness?.stop();
  });

  describe("when carl, a member with no personal key, reads each dataset", () => {
    /** @scenario "A member reads shared-key gateway spend but not another member's personal-key spend" */
    it("reads the shared key's requests and none of ana's or ben's", async () => {
      expect(await readAs({ userId: "usr-carl", sql: READ.requests })).toEqual(["req-shared"]);
    });

    /** @scenario "A member reads shared-key gateway spend but not another member's personal-key spend" */
    it("reads the shared key's ledger rows and none on another member's key or budget", async () => {
      expect(await readAs({ userId: "usr-carl", sql: READ.ledger })).toEqual(["bdg-org/vk-shared"]);
    });

    /** @scenario "A member reads shared-key gateway spend but not another member's personal-key spend" */
    it("reads the shared budget's totals and none of a personal key's budget", async () => {
      expect(await readAs({ userId: "usr-carl", sql: READ.totals })).toEqual(["bdg-org"]);
    });

    /** @scenario "A member reads shared-key gateway spend but not another member's personal-key spend" */
    it("asks the gateway as carl, at the project's organization", async () => {
      asked = [];

      await readAs({ userId: "usr-carl", sql: READ.requests });

      expect(asked).toEqual([
        { organizationId: "org-gateway", reader: { kind: "member", userId: "usr-carl" } },
      ]);
    });
  });

  describe("when ana reads each dataset", () => {
    /** @scenario "A personal key's owner reads their own personal-key gateway spend" */
    it("reads her own and the shared key's requests, not ben's", async () => {
      expect(await readAs({ userId: "usr-ana", sql: READ.requests })).toEqual([
        "req-ana",
        "req-shared",
      ]);
    });

    /** @scenario "A personal key's owner reads their own personal-key gateway spend" */
    it("reads her own and the shared key's ledger rows, not ben's", async () => {
      expect(await readAs({ userId: "usr-ana", sql: READ.ledger })).toEqual([
        "bdg-ana/vk-ana",
        "bdg-org/vk-ana",
        "bdg-org/vk-shared",
      ]);
    });

    /** @scenario "A personal key's owner reads their own personal-key gateway spend" */
    it("reads her own budget's and the shared budget's totals, not ben's", async () => {
      expect(await readAs({ userId: "usr-ana", sql: READ.totals })).toEqual(["bdg-ana", "bdg-org"]);
    });
  });

  describe("when dora, holding virtualKeys:viewOtherPersonal at the organization, reads", () => {
    /** @scenario "A member holding virtualKeys:viewOtherPersonal at the organization reads all gateway spend" */
    it("reads every request, ledger row and budget total", async () => {
      expect(await readAs({ userId: "usr-dora", sql: READ.requests })).toEqual([
        "req-ana",
        "req-ben",
        "req-shared",
      ]);
      expect(await readAs({ userId: "usr-dora", sql: READ.ledger })).toEqual([
        "bdg-ana/vk-ana",
        "bdg-ben/vk-ben",
        "bdg-org/vk-ana",
        "bdg-org/vk-ben",
        "bdg-org/vk-shared",
      ]);
      expect(await readAs({ userId: "usr-dora", sql: READ.totals })).toEqual([
        "bdg-ana",
        "bdg-ben",
        "bdg-org",
      ]);
    });
  });

  describe("when an API key acting for no user reads each dataset", () => {
    /** @scenario "A run with no person behind it reads only shared-key gateway spend" */
    it("reads only the shared key's requests, ledger rows and budget totals", async () => {
      const protections = await unownedKeyProtections();

      expect(await readWith({ protections, sql: READ.requests })).toEqual(["req-shared"]);
      expect(await readWith({ protections, sql: READ.ledger })).toEqual(["bdg-org/vk-shared"]);
      expect(await readWith({ protections, sql: READ.totals })).toEqual(["bdg-org"]);
    });

    /** @scenario "A run with no person behind it reads only shared-key gateway spend" */
    it("asks the gateway as that key, acting for no one", async () => {
      const protections = await unownedKeyProtections();
      asked = [];

      await readWith({ protections, sql: READ.requests });

      expect(asked).toEqual([
        {
          organizationId: "org-gateway",
          reader: { kind: "apiKey", apiKeyId: UNOWNED_KEY_ID, userId: null },
        },
      ]);
    });
  });

  describe("when the gateway cannot answer whose keys are personal", () => {
    /** @scenario "A failed lookup of whose keys are personal refuses the run" */
    it("refuses each dataset's run as unavailable rather than reading it unfiltered", async () => {
      for (const sql of Object.values(READ)) {
        await expect(
          readAs({ userId: "usr-carl", sql, outage: new Error("gateway unreachable") }),
        ).rejects.toBeInstanceOf(LangWatchQLUnavailableError);
      }
    });
  });
});
