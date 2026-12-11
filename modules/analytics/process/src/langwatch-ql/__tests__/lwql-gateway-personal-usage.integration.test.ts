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
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  ADMIT_EVERY_PLACEMENT,
  TEST_RUN_TELEMETRY,
} from "../../app/__tests__/analytics.fixture.ts";
import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import {
  ClickHouseLangWatchQLExecutorRepository,
  LWQL_MULTIPART_FIELD_BYTES,
  LWQL_MULTIPART_STATEMENT_BYTES,
} from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import { withTenantCapability } from "../../rules/langwatch-ql-tenant-capability.rules.ts";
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
  { id: "req-ana", key: "vk-ana", budgets: ["bdg-org", "bdg-ana", "bdg-group"] },
  { id: "req-ben", key: "vk-ben", budgets: ["bdg-org", "bdg-ben", "bdg-group"] },
];

/**
 * A charge of the GROUP budget for erin, a member holding no key, through the shared key: no
 * hidden list names her, so only the reader allow-list keeps her bucket out. It has no request
 * row, so the request spend and the shared budget's total stay as the three requests make them.
 */
const KEYLESS_MEMBER_CHARGE = { id: "req-erin", key: "vk-shared", budgetId: "bdg-group" };

/** A GROUP charge whose bucket, `grp-1`, has no colon and so names no member: '' when parsed. */
const MEMBERLESS_BUCKET_CHARGE = { id: "req-memberless", key: "vk-shared", budgetId: "bdg-group" };

/** Each request's spend; bdg-org is charged by the first three, so its total is their sum. */
const SPEND_NANO_USD: Readonly<Record<string, number>> = {
  "req-shared": 1_000_000_000,
  "req-ana": 2_000_000_000,
  "req-ben": 4_000_000_000,
  "req-erin": 8_000_000_000,
  "req-memberless": 16_000_000_000,
};

/** A GROUP budget keeps one bucket per member: `<groupId>:<userId>`, then the provider if any. */
const GROUP_BUCKET_OF: Readonly<Record<string, string>> = {
  "req-ana": "grp-1:usr-ana",
  "req-ben": "grp-1:usr-ben|provider:openai",
  "req-erin": "grp-1:usr-erin",
  "req-memberless": "grp-1",
};

/**
 * The ledger's scope for a charge of `budgetId` by request `id`, with Scope spelt as the gateway's
 * ledger writer stores it (`scopeToClickHouse`): lowercase, never the enum's name.
 */
function scopeOf({ budgetId, id }: { budgetId: string; id: string }) {
  if (budgetId === "bdg-org") return { Scope: "org", ScopeId: "org-gateway" };
  if (budgetId === "bdg-group") return { Scope: "group", ScopeId: GROUP_BUCKET_OF[id] ?? id };
  const key = REQUESTS.find((request) => request.id === id)?.key ?? id;
  return { Scope: "virtual_key", ScopeId: key };
}

/**
 * What the gateway leaves out for each member: ana and ben each hold a personal key with its own
 * budget, carl holds none, and dora holds virtualKeys:viewOtherPersonal at the organization.
 */
const HIDDEN_FROM: Readonly<Record<string, GatewayHiddenPersonalUsage>> = {
  "usr-ana": { seesOthers: false, virtualKeyIds: ["vk-ben"], budgetIds: ["bdg-ben"] },
  "usr-carl": {
    seesOthers: false,
    virtualKeyIds: ["vk-ana", "vk-ben"],
    budgetIds: ["bdg-ana", "bdg-ben"],
  },
  "usr-dora": { seesOthers: true, virtualKeyIds: [], budgetIds: [] },
};

/** What the gateway leaves out for a reader naming no person: every personal key and budget. */
const HIDDEN_FROM_NO_ONE: GatewayHiddenPersonalUsage = {
  seesOthers: false,
  virtualKeyIds: ["vk-ana", "vk-ben"],
  budgetIds: ["bdg-ana", "bdg-ben"],
};

/** An API key acting for no user, holding no virtualKeys:viewOtherPersonal. */
const UNOWNED_KEY_ID = "key-unowned";
/** An API key acting for no user, holding virtualKeys:viewOtherPersonal at the organization. */
const GRANTED_KEY_ID = "key-granted";

/** What the gateway leaves out for each API key acting for no user, by its grant. */
const HIDDEN_FROM_KEY: Readonly<Record<string, GatewayHiddenPersonalUsage>> = {
  [UNOWNED_KEY_ID]: HIDDEN_FROM_NO_ONE,
  [GRANTED_KEY_ID]: { seesOthers: true, virtualKeyIds: [], budgetIds: [] },
};

/** The stub gateway's answer for `reader`: by its person, else its key, else no one's. */
function hiddenFor(reader: GatewayBudgetReader): GatewayHiddenPersonalUsage {
  const hidden = pickHidden(reader);
  if (!hidden) throw new Error(`no answer for ${JSON.stringify(reader)}`);
  return hidden;
}

/** The stub's entry for `reader`, absent when the stub holds none for it. */
function pickHidden(reader: GatewayBudgetReader): GatewayHiddenPersonalUsage | undefined {
  if (reader.kind === "member") return HIDDEN_FROM[reader.userId];
  if (reader.kind !== "apiKey") return HIDDEN_FROM_NO_ONE;
  if (reader.userId !== null) return HIDDEN_FROM[reader.userId];
  return HIDDEN_FROM_KEY[reader.apiKeyId];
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

/** The GROUP budget's member buckets each dataset holds rows for. */
const GROUP_BUCKETS = {
  ledger:
    "SELECT DISTINCT ScopeId AS id FROM gateway_budget_ledger " +
    "WHERE BudgetId = 'bdg-group' ORDER BY id",
  totals:
    "SELECT DISTINCT ScopeId AS id FROM gateway_budget_totals " +
    "WHERE BudgetId = 'bdg-group' ORDER BY id",
} as const;

/** The shared budget's total spend, as text. */
const SHARED_TOTAL =
  "SELECT toString(sum(SpendNanoUSD)) AS id FROM gateway_budget_totals WHERE BudgetId = 'bdg-org'";

/** A page of the request spend, by the trace each request carries. */
const PAGE_SQL = "SELECT TraceId, GatewayRequestId AS id FROM gateway_request_spend";
const EVERY_TRACE = REQUESTS.map(({ id }) => `trace-${id}`);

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
        return hiddenFor(input.reader);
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

  /** What a page pass over {@link PAGE_SQL} answers for the member `userId`. */
  async function pageAs({ userId, outage }: { userId: string; outage?: Error }) {
    const { tenantA } = harness;
    const result = await serviceAsking({ outage }).executePass({
      project: { id: tenantA.tenantId, lwqlKey: tenantA.rawSecret },
      protections: {
        catalogue: EVERY_CATALOGUE_PERMISSION,
        canSeeCosts: true,
        reader: { kind: "member", userId },
      },
      sql: PAGE_SQL,
      pass: { kind: "page", traceIds: EVERY_TRACE },
      isInstantEvalsEnabled: false,
    });
    return result.rows.map(rowText);
  }

  /**
   * The protections the query door resolves for `apiKeyId`, acting for no user, at the project:
   * the credential `keyCredentialFor` builds, through the real resolver over an authz granting all.
   */
  function keyProtections({ apiKeyId }: { apiKeyId: string }): Promise<LangWatchQLProtections> {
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
        apiKeyId,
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
        TraceId: `trace-${id}`,
        Model: "gpt-5",
        Status: "settled",
        CostNanoUSD: SPEND_NANO_USD[id],
        OccurredAt: AT,
        EventTimestamp: 1,
      })),
    });
    const charges = [
      ...REQUESTS.flatMap(({ id, key, budgets }) =>
        budgets.map((budgetId) => ({ id, key, budgetId })),
      ),
      KEYLESS_MEMBER_CHARGE,
      MEMBERLESS_BUCKET_CHARGE,
    ];
    await harness.admin.insert({
      table: `${facts}.gateway_budget_ledger_events`,
      format: "JSONEachRow",
      values: charges.map(({ id, key, budgetId }) => ({
        TenantId: tenantA.tenantId,
        BudgetId: budgetId,
        ...scopeOf({ budgetId, id }),
        Window: "MONTH",
        VirtualKeyId: key,
        GatewayRequestId: id,
        AmountUSD: ((SPEND_NANO_USD[id] ?? 0) / 1e9).toFixed(6),
        AmountNanoUSD: SPEND_NANO_USD[id],
        Model: "gpt-5",
        ProviderSlot: "primary",
        Status: "success",
        OccurredAt: AT,
        EventTimestamp: 1,
      })),
    });
    // Written beside the rollup's own view, so the totals hold each bucket whatever it does; these
    // rows carry no spend, so a budget's total is what the rollup summed from the ledger.
    await harness.admin.insert({
      table: `${facts}.gateway_budget_scope_totals`,
      format: "JSONEachRow",
      values: charges.map(({ id, budgetId }) => ({
        TenantId: tenantA.tenantId,
        ...scopeOf({ budgetId, id }),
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
      const ledger = await readAs({ userId: "usr-carl", sql: READ.ledger });

      expect(ledger).toEqual(["bdg-org/vk-shared"]);
      expect(ledger).not.toContain("bdg-org/vk-ana");
    });

    /** @scenario "A GROUP budget's per-member rows show only the reader's own" */
    it("reads none of the GROUP budget's member buckets, his holding none", async () => {
      expect(await readAs({ userId: "usr-carl", sql: GROUP_BUCKETS.ledger })).toEqual([]);
      expect(await readAs({ userId: "usr-carl", sql: GROUP_BUCKETS.totals })).toEqual([]);
    });

    /** @scenario "A GROUP budget's per-member rows show only the reader's own" */
    it("reads none of erin's GROUP bucket, though she holds no key the gateway names", async () => {
      const ledger = await readAs({ userId: "usr-carl", sql: READ.ledger });
      const buckets = await readAs({ userId: "usr-carl", sql: GROUP_BUCKETS.totals });

      expect(ledger).toEqual(["bdg-org/vk-shared"]);
      expect(buckets).toEqual([]);
    });

    /** @scenario "A shared budget's total sums every key charged to it" */
    it("reads the shared budget's total over every key, ana's and ben's too", async () => {
      expect(await readAs({ userId: "usr-carl", sql: SHARED_TOTAL })).toEqual(["7000000000"]);
    });

    /** @scenario "A pass over gateway spend reads only what the run may see" */
    it("pages only the shared key's requests", async () => {
      expect(await pageAs({ userId: "usr-carl" })).toEqual(["req-shared"]);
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
        "bdg-group/vk-ana",
        "bdg-org/vk-ana",
        "bdg-org/vk-shared",
      ]);
    });

    /** @scenario "A personal key's owner reads their own personal-key gateway spend" */
    it("reads her own budgets' and the shared budget's totals, not ben's", async () => {
      expect(await readAs({ userId: "usr-ana", sql: READ.totals })).toEqual([
        "bdg-ana",
        "bdg-group",
        "bdg-org",
      ]);
    });

    /** @scenario "A GROUP budget's per-member rows show only the reader's own" */
    it("reads her own GROUP bucket and not ben's", async () => {
      expect(await readAs({ userId: "usr-ana", sql: GROUP_BUCKETS.ledger })).toEqual([
        "grp-1:usr-ana",
      ]);
      expect(await readAs({ userId: "usr-ana", sql: GROUP_BUCKETS.totals })).toEqual([
        "grp-1:usr-ana",
      ]);
    });
  });

  describe("when dora, holding virtualKeys:viewOtherPersonal at the organization, reads", () => {
    /** @scenario "A member holding virtualKeys:viewOtherPersonal at the organization reads all gateway spend" */
    it("reads every request", async () => {
      expect(await readAs({ userId: "usr-dora", sql: READ.requests })).toEqual([
        "req-ana",
        "req-ben",
        "req-shared",
      ]);
    });

    /** @scenario "A member holding virtualKeys:viewOtherPersonal at the organization reads all gateway spend" */
    it("reads every ledger row", async () => {
      expect(await readAs({ userId: "usr-dora", sql: READ.ledger })).toEqual([
        "bdg-ana/vk-ana",
        "bdg-ben/vk-ben",
        "bdg-group/vk-ana",
        "bdg-group/vk-ben",
        "bdg-group/vk-shared",
        "bdg-org/vk-ana",
        "bdg-org/vk-ben",
        "bdg-org/vk-shared",
      ]);
    });

    /** @scenario "A member holding virtualKeys:viewOtherPersonal at the organization reads all gateway spend" */
    it("reads every budget total", async () => {
      expect(await readAs({ userId: "usr-dora", sql: READ.totals })).toEqual([
        "bdg-ana",
        "bdg-ben",
        "bdg-group",
        "bdg-org",
      ]);
    });

    /** @scenario "A GROUP budget's per-member rows show only the reader's own" */
    it("reads every member's GROUP bucket", async () => {
      const buckets = ["grp-1", "grp-1:usr-ana", "grp-1:usr-ben|provider:openai", "grp-1:usr-erin"];

      expect(await readAs({ userId: "usr-dora", sql: GROUP_BUCKETS.ledger })).toEqual(buckets);
      expect(await readAs({ userId: "usr-dora", sql: GROUP_BUCKETS.totals })).toEqual(buckets);
    });
  });

  describe("when an API key acting for no user, without virtualKeys:viewOtherPersonal, reads", () => {
    /** @scenario "A run with no person behind it reads only shared-key gateway spend" */
    it("reads only the shared key's requests, ledger rows and budget totals", async () => {
      const protections = await keyProtections({ apiKeyId: UNOWNED_KEY_ID });

      expect(await readWith({ protections, sql: READ.requests })).toEqual(["req-shared"]);
      expect(await readWith({ protections, sql: READ.ledger })).toEqual(["bdg-org/vk-shared"]);
      expect(await readWith({ protections, sql: READ.totals })).toEqual(["bdg-org"]);
      expect(await readWith({ protections, sql: GROUP_BUCKETS.totals })).toEqual([]);
    });

    /** @scenario "A run with no person behind it reads only shared-key gateway spend" */
    it("asks the gateway as that key, acting for no one", async () => {
      const protections = await keyProtections({ apiKeyId: UNOWNED_KEY_ID });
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

  describe("when an API key acting for no user, holding virtualKeys:viewOtherPersonal, reads", () => {
    /** @scenario "An API key acting for no user that holds virtualKeys:viewOtherPersonal reads all gateway spend" */
    it("reads every request, ledger row, budget total and GROUP bucket", async () => {
      const protections = await keyProtections({ apiKeyId: GRANTED_KEY_ID });

      expect(await readWith({ protections, sql: READ.requests })).toEqual([
        "req-ana",
        "req-ben",
        "req-shared",
      ]);
      expect(await readWith({ protections, sql: READ.ledger })).toEqual([
        "bdg-ana/vk-ana",
        "bdg-ben/vk-ben",
        "bdg-group/vk-ana",
        "bdg-group/vk-ben",
        "bdg-group/vk-shared",
        "bdg-org/vk-ana",
        "bdg-org/vk-ben",
        "bdg-org/vk-shared",
      ]);
      expect(await readWith({ protections, sql: READ.totals })).toEqual([
        "bdg-ana",
        "bdg-ben",
        "bdg-group",
        "bdg-org",
      ]);
      expect(await readWith({ protections, sql: GROUP_BUCKETS.totals })).toEqual([
        "grp-1",
        "grp-1:usr-ana",
        "grp-1:usr-ben|provider:openai",
        "grp-1:usr-erin",
      ]);
    });

    /** @scenario "An API key acting for no user that holds virtualKeys:viewOtherPersonal reads all gateway spend" */
    it("asks the gateway as that key, acting for no one", async () => {
      const protections = await keyProtections({ apiKeyId: GRANTED_KEY_ID });
      asked = [];

      await readWith({ protections, sql: READ.requests });

      expect(asked).toEqual([
        {
          organizationId: "org-gateway",
          reader: { kind: "apiKey", apiKeyId: GRANTED_KEY_ID, userId: null },
        },
      ]);
    });
  });

  describe("given a GROUP bucket whose ScopeId names no member", () => {
    /** @scenario "A GROUP budget's per-member rows show only the reader's own" */
    it("is read by no API key acting for no user without the permission", async () => {
      const protections = await keyProtections({ apiKeyId: UNOWNED_KEY_ID });

      expect(await readWith({ protections, sql: GROUP_BUCKETS.ledger })).toEqual([]);
      expect(await readWith({ protections, sql: GROUP_BUCKETS.totals })).toEqual([]);
    });

    /** @scenario "A GROUP budget's per-member rows show only the reader's own" */
    it("is read by no member without the permission", async () => {
      for (const userId of ["usr-carl", "usr-ana"]) {
        expect(await readAs({ userId, sql: GROUP_BUCKETS.ledger })).not.toContain("grp-1");
        expect(await readAs({ userId, sql: GROUP_BUCKETS.totals })).not.toContain("grp-1");
      }
    });

    /** @scenario "A GROUP budget's per-member rows show only the reader's own" */
    it("is read by dora, who holds virtualKeys:viewOtherPersonal at the organization", async () => {
      expect(await readAs({ userId: "usr-dora", sql: GROUP_BUCKETS.ledger })).toContain("grp-1");
      expect(await readAs({ userId: "usr-dora", sql: GROUP_BUCKETS.totals })).toContain("grp-1");
    });
  });

  describe("when a statement binding values is about the size of a multipart field", () => {
    const BOUND = { keys: ["vk-ana", "vk-ben"] };
    const read = (padding: string) =>
      `SELECT GatewayRequestId AS id FROM ${harness.names.database}.gateway_request_spend ` +
      `WHERE NOT has({keys:Array(String)}, VirtualKeyId) AND GatewayRequestId != '${padding}' ` +
      "ORDER BY id";

    /** The capability and projects the service runs carl's read with. */
    async function carlsRun() {
      const execute = vi.spyOn(executor, "execute");
      await readAs({ userId: "usr-carl", sql: READ.requests });
      const [request] = execute.mock.calls[0] ?? [];
      execute.mockRestore();
      if (!request) throw new Error("the service ran no statement");
      return { tenantCapability: request.tenantCapability, projectIds: request.projectIds };
    }

    /** The rows of a bound read whose statement, as the executor sends it, is `bytes` long. */
    async function readOfBytes({ bytes }: { bytes: number }): Promise<string[]> {
      const run = await carlsRun();
      const sentBytes = (sql: string) =>
        Buffer.byteLength(
          withTenantCapability({
            sql,
            setting: harness.names.tenantSetting,
            capability: run.tenantCapability,
            projectIds: run.projectIds,
          }).sql,
          "utf8",
        );
      const sql = read("x".repeat(bytes - sentBytes(read(""))));
      expect(sentBytes(sql)).toBe(bytes);

      const result = await executor.execute({ sql, parameters: BOUND, ...run });
      return result.rows.map(rowText);
    }

    /** @scenario "A large bound statement still runs" */
    it("runs one exactly the field less its FORMAT margin, its values in the body", async () => {
      expect(await readOfBytes({ bytes: LWQL_MULTIPART_STATEMENT_BYTES })).toEqual(["req-shared"]);
    });

    /** @scenario "A large bound statement still runs" */
    it("runs one the FORMAT suffix would push past the field, its values on the URL", async () => {
      expect(await readOfBytes({ bytes: LWQL_MULTIPART_FIELD_BYTES - 6 })).toEqual(["req-shared"]);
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

    /** @scenario "A pass over gateway spend reads only what the run may see" */
    it("refuses a pass as unavailable rather than paging the spend unfiltered", async () => {
      await expect(
        pageAs({ userId: "usr-carl", outage: new Error("gateway unreachable") }),
      ).rejects.toBeInstanceOf(LangWatchQLUnavailableError);
    });
  });
});
