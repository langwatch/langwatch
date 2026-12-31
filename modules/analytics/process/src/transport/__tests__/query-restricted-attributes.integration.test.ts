/**
 * A custom attribute a data-privacy rule restricts, read through every LangWatchQL door over a real
 * ClickHouse: a reader the rule names is the control beside one it does not.
 * @see specs/lwql/restricted-attributes.feature
 * @vitest-environment node
 */
import type { LangWatchQLProtections } from "@langwatch/analytics-contract";
import {
  EMPTY_AUDIENCE,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type DataPrivacyApi,
  type ResolvedAudience,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  ADMIT_EVERY_PLACEMENT,
  TEST_RUN_TELEMETRY,
} from "../../app/__tests__/analytics.fixture.ts";
import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import {
  type LangWatchQLClickHouseHarness,
  selectRows,
  startLangWatchQLClickHouse,
  TENANT_A,
} from "../../langwatch-ql/__tests__/lwql-clickhouse-harness.ts";
import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import { authzGranting } from "../../services/__tests__/lwql-catalogue-access.fixture.ts";
import type { LangWatchQLViewDefinition } from "../../services/langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLService } from "../../services/langwatch-ql.service.ts";
import { WorkbenchProtectionsService } from "../../services/workbench-protections.service.ts";
import { mountQueryDoor } from "./query-door.harness.ts";

const ATTRIBUTES = {
  "metadata.salary_band": "restricted-band",
  "acme.payroll.amount": "restricted-amount",
  "langwatch.metadata.salary_band": "restricted-spelling",
  profile: '\n\t{"age":"restricted-age","city":"Utrecht"}',
  review: '{"\\u0061ge":"restricted-escape"}',
  notes: '{"message":"open","language":"en"}',
  "metadata.channel": "web",
};
const OPEN_ATTRIBUTES = { notes: ATTRIBUTES.notes, "metadata.channel": "web" };
/** The gateway stores a request's metadata without the record's name. */
const BARE_METADATA = { salary_band: "restricted-bare" };
const PEOPLE = { ...EMPTY_AUDIENCE, groupIds: ["group-people"] };
/** A key is named beside the admins, never alone (ADR-208). */
const PEOPLE_KEY = { ...EMPTY_AUDIENCE, admins: true, apiKeyIds: ["key-people"] };
const restrictedTo = (audience: ResolvedAudience): ResolvedDataPrivacy => ({
  ...PLATFORM_DEFAULT_DATA_PRIVACY,
  customAttributes: [
    "metadata.salary_band",
    "acme.payroll.*",
    "profile.age",
    "review.age",
    "notes.age",
  ].map((pattern) => ({ pattern, disposition: "restrict" as const, audience })),
});

const TENANT = TENANT_A.tenantId;
const PROJECT = { id: TENANT, lwqlKey: TENANT_A.rawSecret };
const mapColumnsOf = (view: LangWatchQLViewDefinition) =>
  view.columns.filter(({ type }) => type === "Map(String, String)").map(({ name }) => name);
/** Every catalogued view that publishes an attribute map. */
const VIEWS = LWQL_VIEW_CATALOG.filter((view) => mapColumnsOf(view).length > 0);
const MAPS = VIEWS.flatMap((view) =>
  mapColumnsOf(view).map((column): [view: string, column: string] => [view.name, column]),
);

const viewProvisioning = LangWatchQLViewProvisioningService.create();
const answerSchema = z.object({ rows: z.array(z.record(z.string(), z.unknown())) });

function protectionsOver({
  groupIds = [],
  audience = PEOPLE,
}: { groupIds?: readonly string[]; audience?: ResolvedAudience } = {}) {
  const policy = restrictedTo(audience);
  return WorkbenchProtectionsService.create({
    authz: authzGranting({ grants: () => true, groupIds }).authz,
    dataPrivacy: createApiFixture<DataPrivacyApi>({
      getResolvedForProject: async () => policy,
      getResolvedForProjects: async () => policy,
    }),
    projects: createApiFixture<ProjectApi>({ findById: async () => null }),
  });
}

const memberOf = (groupIds: readonly string[]) =>
  protectionsOver({ groupIds }).resolveMemberProtections({ userId: "user-1", projectId: TENANT });

const keyNamed = (apiKeyId: string) =>
  protectionsOver({ audience: PEOPLE_KEY }).resolveApiKeyProtections({
    projectId: TENANT,
    credential: {
      kind: "apiKey",
      apiKeyId,
      userId: null,
      organizationId: "org-1",
      projectId: TENANT,
      teamId: "team-1",
    },
  });

/** The view's table with one row: times now, string sort keys filled, string maps `ATTRIBUTES`. */
async function seedAttributes({
  harness,
  view,
}: {
  harness: LangWatchQLClickHouseHarness;
  view: LangWatchQLViewDefinition;
}): Promise<void> {
  const table = view.sourceTable;
  const inTable = `database = '${harness.factDatabase}' AND table = '${table}'`;
  const columns = await selectRows<{ name: string; type: string; is_in_sorting_key: number }>(
    harness.admin,
    `SELECT name, type, is_in_sorting_key FROM system.columns ` +
      `WHERE ${inTable} AND default_kind IN ('', 'DEFAULT')`,
  );
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  const valueOf = ({ name, type, is_in_sorting_key }: (typeof columns)[number]): unknown => {
    if (name === (view.tenantColumn ?? "TenantId")) return TENANT;
    if (name === "_retention_days") return 0;
    // The gateway's map is computed from this text.
    if (name === "Metadata") return JSON.stringify({ ...ATTRIBUTES, ...BARE_METADATA });
    if (name === view.dedup.signColumn) return 1;
    if (/^Map\(.*String\)?, String\)$/.test(type)) return ATTRIBUTES;
    if (type.startsWith("DateTime")) return now;
    if (type.startsWith("Date")) return now.slice(0, 10);
    if (is_in_sorting_key && /String/.test(type)) return `attributes-${name}`;
    return undefined;
  };
  await harness.admin.command({ query: `TRUNCATE TABLE ${harness.factDatabase}.${table}` });
  await harness.admin.insert({
    table: `${harness.factDatabase}.${table}`,
    format: "JSONEachRow",
    values: [Object.fromEntries(columns.map((column) => [column.name, valueOf(column)]))],
  });
}

describe("given attributes a rule restricts to one group and one key", () => {
  let harness: LangWatchQLClickHouseHarness;
  let executor: ClickHouseLangWatchQLExecutorRepository;
  let service: LangWatchQLService;
  let outsider: LangWatchQLProtections;
  let insider: LangWatchQLProtections;

  const read = async (protections: LangWatchQLProtections, sql: string) => {
    const { rows } = await service.execute({
      project: PROJECT,
      protections,
      sql,
      isInstantEvalsEnabled: false,
    });
    return rows;
  };

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({
      suite: "restrattrs",
      facts: "migrated",
      server: "native-when-configured",
    });
    const { names, factDatabase: facts } = harness;
    await harness.applyAsAdmin(
      viewProvisioning.setupStatements({
        names,
        sourceDatabase: facts,
        views: VIEWS,
        dedup: SHIPPED_LWQL_DEDUP,
      }),
    );
    await harness.applyAccessModel({ views: VIEWS, sourceDatabase: facts });
    for (const view of VIEWS) await seedAttributes({ harness, view });
    executor = ClickHouseLangWatchQLExecutorRepository.create({
      connection: {
        ...harness.restrictedConnection(),
        database: names.database,
        tenantSetting: names.tenantSetting,
      },
    });
    service = LangWatchQLService.create({
      runTelemetry: TEST_RUN_TELEMETRY,
      placement: ADMIT_EVERY_PLACEMENT,
      executor,
      database: names.database,
      views: VIEWS,
    });
    [outsider, insider] = await Promise.all([memberOf([]), memberOf(["group-people"])]);
  }, 600_000);

  afterAll(async () => {
    await executor?.close();
    await harness?.stop();
  });

  describe("when members run a statement, as a chart, the SQL editor, its export and Langy do", () => {
    /** @scenario "A member outside the audience reads the attributes without the restricted ones" */
    /** @scenario "A member of the audience reads the restricted attributes" */
    it.each(MAPS)("answers %s.%s whole only to the group's member", async (view, column) => {
      const sql = `SELECT ${column} AS attributes FROM ${view}`;

      expect(await read(outsider, sql)).toEqual([{ attributes: OPEN_ATTRIBUTES }]);
      expect(await read(insider, sql)).toEqual([
        { attributes: column === "MetadataMap" ? { ...ATTRIBUTES, ...BARE_METADATA } : ATTRIBUTES },
      ]);
    });

    /** @scenario "A member outside the audience reads the attributes without the restricted ones" */
    /** @scenario "A member of the audience reads the restricted attributes" */
    it.each([
      ["the key", "SELECT Attributes['metadata.salary_band'] AS v FROM traces"],
      ["a computed key", "SELECT Attributes[concat('metadata.', 'salary_band')] AS v FROM traces"],
      ["toString", "SELECT toString(Attributes) AS v FROM traces"],
      ["mapValues", "SELECT mapValues(Attributes) AS v FROM traces"],
      ["mapFilter", "SELECT mapFilter((k, v) -> k LIKE '%payroll%', Attributes) AS v FROM traces"],
      ["arrayJoin", "SELECT arrayJoin(mapValues(Attributes)) AS v FROM traces"],
      ["the values subcolumn", "SELECT Attributes.values AS v FROM traces"],
      ["a qualified name", "SELECT t.Attributes AS v FROM traces AS t"],
      ["a subquery", "SELECT v FROM (SELECT Attributes AS v FROM traces)"],
      ["a WITH", "WITH a AS (SELECT Attributes AS v FROM traces) SELECT v FROM a"],
      [
        "a UNION",
        "SELECT Attributes AS v FROM traces LIMIT 5 UNION ALL SELECT SpanAttributes AS v FROM spans LIMIT 5",
      ],
      [
        "a join",
        "SELECT s.SpanAttributes AS v FROM traces AS t JOIN spans AS s ON t.TenantId = s.TenantId",
      ],
      [
        "a time-bounded read",
        "SELECT SpanAttributes AS v FROM spans WHERE StartTime >= today() - 2",
      ],
      [
        "a time-bounded trace read",
        "SELECT Attributes AS v FROM traces WHERE OccurredAt >= today() - 2",
      ],
    ])("withholds the value read through %s", async (_shape, sql) => {
      expect(JSON.stringify(await read(outsider, sql))).not.toContain("restricted-");
      expect(JSON.stringify(await read(insider, sql))).toContain("restricted-");
    });

    /** @scenario "A restricted attribute cannot be found by filtering, grouping or joining" */
    it.each([
      [
        "a filter",
        "SELECT count() AS n FROM traces WHERE Attributes['metadata.salary_band'] = 'restricted-band'",
      ],
      [
        "a map test",
        "SELECT countIf(mapContains(SpanAttributes, 'acme.payroll.amount')) AS n FROM spans",
      ],
      [
        "a join key",
        "SELECT count() AS n FROM traces AS t JOIN spans AS s ON s.SpanAttributes['metadata.salary_band'] = t.Attributes['metadata.salary_band'] AND t.Attributes['metadata.salary_band'] != ''",
      ],
      [
        "a group",
        "SELECT countIf(band != '') AS n FROM (SELECT Attributes['metadata.salary_band'] AS band FROM traces GROUP BY band)",
      ],
    ])("reads the key as absent in %s", async (_shape, sql) => {
      expect((await read(outsider, sql)).map(({ n }) => Number(n))).toEqual([0]);
      expect((await read(insider, sql)).map(({ n }) => Number(n))).toEqual([1]);
    });

    /** @scenario "A rule on a key nested in an attribute's JSON withholds that attribute" */
    /** @scenario "A nested key is compared as a whole key" */
    it.each([
      ["the key as written, after a line break", "profile", ""],
      ["the key written with an escape", "review", ""],
      ["other keys that contain its name", "notes", ATTRIBUTES.notes],
    ] as const)("reads an attribute whose JSON holds %s", async (_case, attribute, open) => {
      const sql = `SELECT Attributes['${attribute}'] AS v FROM traces`;

      expect(await read(outsider, sql)).toEqual([{ v: open }]);
      expect(await read(insider, sql)).toEqual([{ v: ATTRIBUTES[attribute] }]);
    });
  });

  describe("when keys query over REST, as the CLI and the MCP server do", () => {
    /** @scenario "A query key reads a restricted attribute only when the rule names it" */
    it("answers the restricted attributes to the key the rule names alone", async () => {
      const ask = async (protections: LangWatchQLProtections) => {
        const door = mountQueryDoor({ tenant: () => PROJECT, service: () => service, protections });
        const response = await door.fetch("/api/v1/query", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sql: "SELECT Attributes AS attributes FROM traces" }),
        });
        return answerSchema.parse(await response.json()).rows;
      };
      const projectKey = await protectionsOver().resolveApiKeyProtections({
        projectId: TENANT,
        credential: { kind: "legacyProjectKey" },
      });

      expect(await ask(projectKey)).toEqual([{ attributes: OPEN_ATTRIBUTES }]);
      expect(await ask(await keyNamed("key-other"))).toEqual([{ attributes: OPEN_ATTRIBUTES }]);
      expect(await ask(await keyNamed("key-people"))).toEqual([{ attributes: ATTRIBUTES }]);
    });
  });

  describe("when a pass reads the project's traces for an online evaluation", () => {
    /** @scenario "An online evaluation's pass reads without the restricted attributes" */
    it("leaves them out of a page, and keeps them for a reader the rule names", async () => {
      const page = async (protections: LangWatchQLProtections) => {
        const { rows } = await service.executePass({
          project: PROJECT,
          protections,
          sql: "SELECT TraceId, Attributes FROM traces",
          pass: { kind: "page", traceIds: ["attributes-TraceId"] },
          isInstantEvalsEnabled: false,
        });
        return rows.map(({ Attributes }) => Attributes);
      };
      const job = await protectionsOver().resolveSavedBackgroundQueryProtections({
        projectId: TENANT,
      });

      expect(await page(job)).toEqual([OPEN_ATTRIBUTES]);
      expect(await page(insider)).toEqual([ATTRIBUTES]);
    });
  });
});
