/**
 * What a run sends by placement (ADR-200, plan §2.4 and §2.5): a pushed organisation's own server
 * gets organisation-bound hashes and the key-map check on every request; a postgres-mode private
 * server and the shared server get the plain hashes and no check, as before.
 * @see specs/lwql/isolation.feature
 * @vitest-environment node
 */
import type { TenantRoute } from "@langwatch/clickhouse-client";
import { describe, expect, it } from "vitest";

import {
  ADMIT_EVERY_PLACEMENT,
  NOTHING_HIDDEN_PERSONAL_USAGE,
  TEST_RUN_TELEMETRY,
} from "../../app/__tests__/analytics.fixture.ts";
import {
  type LwqlKeyMapModeOf,
  RoutedLangWatchQLExecutorRepository,
} from "../../repositories/clickhouse/clickhouse.langwatch-ql-routed-executor.repository.ts";
import {
  type LangWatchQLConnection,
  type LangWatchQLExecutionRequest,
  type LangWatchQLExecutionResult,
  LangWatchQLExecutorRepository,
} from "../../repositories/langwatch-ql-executor.repository.ts";
import { privateReaderOf } from "../../rules/lwql-private-reader.rules.ts";
import { LangWatchQLCapabilityService } from "../langwatch-ql-capability.service.ts";
import { LangWatchQLService } from "../langwatch-ql.service.ts";
import { EVERY_CATALOGUE_PERMISSION } from "./lwql-catalogue-access.fixture.ts";

const capability = LangWatchQLCapabilityService.create();

const TEST_READER = ({ organizationId }: { organizationId: string }) =>
  privateReaderOf({ keyPepper: "test-pepper", organizationId });

const SHARED: LangWatchQLConnection = {
  url: "http://shared.invalid:8123",
  username: "langwatch_lwql",
  password: "lwql-secret",
  database: "analytics",
  tenantSetting: "custom_lwql_key_hash",
};
const ORGANIZATION_ID = "org-pushed";
const PRIVATE_ROUTE: TenantRoute = {
  kind: "private",
  organizationId: ORGANIZATION_ID,
  url: "https://route-user:route-password@private.invalid:8443/acme_db",
};
const PROJECTS = [
  { id: "project-1", lwqlKey: "key-1" },
  { id: "project-2", lwqlKey: "key-2" },
];
const PROJECT_IDS = PROJECTS.map((project) => project.id);
const PROTECTIONS = {
  catalogue: EVERY_CATALOGUE_PERMISSION,
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};
const SQL = "SELECT count() AS n FROM trace_metrics LIMIT 1";

const PUSHED: LwqlKeyMapModeOf = () => ({ kind: "mode", mode: "pushed" });
const POSTGRES: LwqlKeyMapModeOf = () => ({ kind: "mode", mode: "postgres" });
const REFUSED: LwqlKeyMapModeOf = () => ({
  kind: "refused",
  variables: ["LWQL_PRIVATE_KEY_MAP__acme__org-pushed"],
});

class RecordingExecutor extends LangWatchQLExecutorRepository {
  readonly requests: LangWatchQLExecutionRequest[] = [];

  constructor(readonly connection: LangWatchQLConnection) {
    super();
  }

  execute(request: LangWatchQLExecutionRequest): Promise<LangWatchQLExecutionResult> {
    this.requests.push(request);

    return Promise.resolve({
      columns: [{ name: "n", type: "UInt64" }],
      rows: [],
      statistics: { elapsedMs: 1, rowsRead: 0, bytesRead: 0, rowsReturned: 0 },
    });
  }
}

/** A service over the real routed executor, recording what each server is handed. */
function serviceOn({
  route,
  keyMapModeOf,
}: {
  route: TenantRoute;
  keyMapModeOf?: LwqlKeyMapModeOf;
}) {
  const executors: RecordingExecutor[] = [];
  const routed = RoutedLangWatchQLExecutorRepository.create({
    privateReader: TEST_READER,
    connection: SHARED,
    route: () => Promise.resolve(route),
    createExecutor: ({ connection }) => {
      const executor = new RecordingExecutor(connection);
      executors.push(executor);
      return executor;
    },
    ...(keyMapModeOf ? { keyMapModeOf } : {}),
  });
  const service = LangWatchQLService.create({
    personalUsage: NOTHING_HIDDEN_PERSONAL_USAGE,
    runTelemetry: TEST_RUN_TELEMETRY,
    placement: ADMIT_EVERY_PLACEMENT,
    executor: routed,
    database: SHARED.database,
  });
  const requests = () => executors.flatMap((executor) => executor.requests);
  return { service, requests };
}

const plainCapability = capability.tenantCapabilitySet({
  secrets: PROJECTS.map((project) => project.lwqlKey),
});
const boundCapability = capability.tenantCapabilitySet({
  secrets: PROJECTS.map((project) => project.lwqlKey),
  domain: { kind: "organisation", organizationId: ORGANIZATION_ID },
});

describe("given a run over two projects of a pushed organisation", () => {
  describe("when the service runs it on the organisation's own server", () => {
    /** @scenario "The executor sends a pushed server organisation-bound hashes" */
    it("sends their organisation-bound hashes on every request, never the plain ones", async () => {
      const { service, requests } = serviceOn({ route: PRIVATE_ROUTE, keyMapModeOf: PUSHED });

      await service.executeForProjects({ projects: PROJECTS, protections: PROTECTIONS, sql: SQL });

      expect(requests().length).toBeGreaterThan(0);
      for (const request of requests()) {
        expect(request.tenantCapability).toBe(boundCapability);
        expect(request.tenantCapability).not.toContain(
          capability.tenantCapability({ secret: "key-1" }),
        );
      }
    });

    /** @scenario "The key-map check is added in one place, and only for a pushed placement" */
    it("asks the key-map check over the run's own projects on every request", async () => {
      const { service, requests } = serviceOn({ route: PRIVATE_ROUTE, keyMapModeOf: PUSHED });

      await service.executeForProjects({ projects: PROJECTS, protections: PROTECTIONS, sql: SQL });

      for (const request of requests()) {
        expect(request.keyMapGuard).toEqual({ projectIds: request.projectIds });
        expect(request.projectIds).toEqual(PROJECT_IDS);
      }
    });
  });

  describe("when a pass runs over one of its projects", () => {
    /** @scenario "The executor sends a pushed server organisation-bound hashes" */
    it("sends that project's organisation-bound hash with the key-map check", async () => {
      const { service, requests } = serviceOn({ route: PRIVATE_ROUTE, keyMapModeOf: PUSHED });

      await service.executePass({
        project: PROJECTS[0]!,
        protections: PROTECTIONS,
        sql: SQL,
        pass: { kind: "probe" },
        isInstantEvalsEnabled: false,
      });

      expect(requests()).toEqual([
        expect.objectContaining({
          tenantCapability: capability.organisationBoundCapability({
            organizationId: ORGANIZATION_ID,
            secret: "key-1",
          }),
          keyMapGuard: { projectIds: ["project-1"] },
        }),
      ]);
    });
  });
});

describe("given the same run on a postgres-mode private server or the shared server", () => {
  for (const [placement, route, keyMapModeOf] of [
    ["a postgres-mode private server", PRIVATE_ROUTE, POSTGRES],
    ["a private server with no key map mode read", PRIVATE_ROUTE, undefined],
    ["the shared server", { kind: "shared" } as TenantRoute, PUSHED],
  ] as const) {
    describe(`when the service runs it on ${placement}`, () => {
      /** @scenario "The executor sends a pushed server organisation-bound hashes" */
      /** @scenario "Shared and postgres-mode runs are unchanged" */
      it("sends the plain hashes and no key-map check, as before", async () => {
        const { service, requests } = serviceOn({
          route,
          ...(keyMapModeOf ? { keyMapModeOf } : {}),
        });

        await service.executeForProjects({
          projects: PROJECTS,
          protections: PROTECTIONS,
          sql: SQL,
        });

        expect(requests().length).toBeGreaterThan(0);
        for (const request of requests()) {
          expect(request.tenantCapability).toBe(plainCapability);
          expect(request.keyMapGuard).toBeUndefined();
        }
      });
    });
  }
});

describe("given a private organisation whose key map mode is unreadable", () => {
  describe("when a run reaches its route", () => {
    it("is refused lwql_unavailable and nothing is sent to any server", async () => {
      const { service, requests } = serviceOn({ route: PRIVATE_ROUTE, keyMapModeOf: REFUSED });

      await expect(
        service.executeForProjects({ projects: PROJECTS, protections: PROTECTIONS, sql: SQL }),
      ).rejects.toMatchObject({ code: "lwql_unavailable", retryable: false });
      expect(requests()).toEqual([]);
    });
  });
});

describe("given a member's statement that calls throwIf on a pushed organisation", () => {
  describe("when the service is asked to run it", () => {
    /** @scenario "A caller's own throwIf is refused by the validator" */
    it("is refused as not permitted before any SQL runs", async () => {
      const { service, requests } = serviceOn({ route: PRIVATE_ROUTE, keyMapModeOf: PUSHED });

      await expect(
        service.executeForProjects({
          projects: PROJECTS,
          protections: PROTECTIONS,
          sql: "SELECT throwIf(count() = 0, 'lwql_key_map_incomplete') AS x FROM trace_metrics LIMIT 1",
        }),
      ).rejects.toMatchObject({ code: "lwql_not_permitted" });
      expect(requests()).toEqual([]);
    });
  });
});

describe("given a statement that reads annotations, a PostgreSQL-resident dataset", () => {
  describe.each([
    { as: "in its FROM clause", sql: "SELECT count() AS n FROM annotations LIMIT 1" },
    {
      as: "as the right side of a JOIN",
      sql: "SELECT count() AS n FROM trace_metrics AS t INNER JOIN annotations AS a ON a.TraceId = t.TraceId LIMIT 1",
    },
    {
      as: "inside a CTE",
      sql: "WITH a AS (SELECT TraceId FROM annotations) SELECT count() AS n FROM a LIMIT 1",
    },
    {
      as: "inside a subquery in WHERE",
      sql: "SELECT count() AS n FROM trace_metrics WHERE TraceId IN (SELECT TraceId FROM annotations) LIMIT 1",
    },
  ])("when a member of a pushed organisation reads it $as", ({ sql }) => {
    /** @scenario "A pushed organisation's statement naming a PostgreSQL-resident dataset is refused by name" */
    it("is refused lwql_dataset_not_on_server naming annotations, before any SQL runs", async () => {
      const { service, requests } = serviceOn({ route: PRIVATE_ROUTE, keyMapModeOf: PUSHED });

      await expect(
        service.executeForProjects({ projects: PROJECTS, protections: PROTECTIONS, sql }),
      ).rejects.toMatchObject({
        code: "lwql_dataset_not_on_server",
        httpStatus: 422,
        message: expect.stringContaining("annotations"),
      });
      expect(requests()).toEqual([]);
    });
  });

  describe("when a member of a postgres-mode private organisation reads it", () => {
    /** @scenario "A postgres-mode organisation still reads PostgreSQL-resident datasets" */
    it("answers as before", async () => {
      const { service, requests } = serviceOn({ route: PRIVATE_ROUTE, keyMapModeOf: POSTGRES });

      await service.executeForProjects({
        projects: PROJECTS,
        protections: PROTECTIONS,
        sql: "SELECT count() AS n FROM annotations LIMIT 1",
      });

      expect(requests().length).toBeGreaterThan(0);
    });
  });
});
