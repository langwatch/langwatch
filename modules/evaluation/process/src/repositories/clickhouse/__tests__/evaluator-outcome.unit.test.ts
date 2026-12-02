/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluator-outcome-counts.feature
 * Outcome counts over one organization's projects, read as set statements against a fake store.
 */
import {
  ClickHouseQueryClient,
  type QueryDriver,
  type QueryRequest,
  RetryPolicy,
  TenantGuard,
} from "@langwatch/clickhouse-client";
import { CLICKHOUSE_STATEMENT_RETRY_MESSAGE_FRAGMENTS } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import { EvaluatorOutcomeService } from "../../../features/monitors/services/evaluator-outcome.service.ts";
import {
  ClickHouseEvaluationSession,
  type EvaluationClickHouseClient,
  type EvaluationClickHouseQuery,
} from "../clickhouse.evaluation-session.store.ts";
import { ClickHouseMonitorPerformanceRepository } from "../monitor-performance.repository.ts";

const SINCE = 1_800_000_000_000;
const UNTIL = SINCE + 24 * 60 * 60 * 1000;
const LAST_ERROR_AT = SINCE + 1000;

const projectIdsOf = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `project-${String(index).padStart(4, "0")}`);

/** A refusal shaped as the ClickHouse client surfaces it: the server's code and type. */
const refusal = ({ code, type }: { code: string; type: string }): Error =>
  Object.assign(new Error(`Code: ${code}. DB::Exception: refused. (${type})`), { code, type });

const TIMEOUT = { code: "159", type: "TIMEOUT_EXCEEDED" };

type Statement = { tenants: string[]; request: EvaluationClickHouseQuery };

/** One evaluator's outcome row for a project, as the outcome statement answers it. */
const outcomeRowOf = (tenant: string) => ({
  TenantId: tenant,
  EvaluatorId: `${tenant}-monitor`,
  EvaluatorType: "langevals/llm_boolean",
  ErrorCode: "timeout",
  Runs: "3",
  Errors: "1",
  Skipped: "1",
  LastErrorAt: String(LAST_ERROR_AT),
});

/** One evaluator row per project, ordered by project as ClickHouse orders them. */
function fakeClickHouse({ refuse }: { refuse?: (tenants: string[]) => Error | undefined } = {}) {
  const statements: Statement[] = [];
  let running = 0;
  let mostAtOnce = 0;
  const client: EvaluationClickHouseClient = {
    insert: async () => {
      throw new Error("a count read must not write");
    },
    query: async (request) => ({
      json: async <T>() => {
        const tenants = [...(request.tenantIds ?? [String(request.query_params.tenantId)])];
        statements.push({ tenants, request });
        running += 1;
        mostAtOnce = Math.max(mostAtOnce, running);
        await new Promise((resolve) => setTimeout(resolve, 0));
        running -= 1;
        const refused = refuse?.(tenants);
        if (refused !== undefined) throw refused;
        return tenants.toSorted().map((tenant) => outcomeRowOf(tenant) as T);
      },
    }),
  };
  const service = EvaluatorOutcomeService.create({
    repository: ClickHouseMonitorPerformanceRepository.create({
      resolveClient: async () => client,
    }),
  });
  return { service, statements, mostAtOnce: () => mostAtOnce };
}

/** The process's own client and retry policy over a fake server: every attempt is recorded. */
function processClient({ answer }: { answer: (tenants: string[]) => Error | undefined }) {
  const attempts: string[][] = [];
  const driver: QueryDriver = {
    execute: async <Row>(request: QueryRequest) => {
      const tenants = [...(request.tenantIds ?? [request.tenantId])];
      attempts.push(tenants);
      const refused = answer(tenants);
      if (refused !== undefined) throw refused;
      return { rows: tenants.map(outcomeRowOf) as Row[] };
    },
    insert: async () => {
      throw new Error("a count read must not write");
    },
    command: async () => {
      throw new Error("a count read must not run a command");
    },
  };
  const clickhouse = new ClickHouseQueryClient({
    driver,
    tenantGuard: new TenantGuard(),
    retries: new RetryPolicy({
      transientMessageFragments: CLICKHOUSE_STATEMENT_RETRY_MESSAGE_FRAGMENTS,
      sleep: async () => undefined,
    }),
  });
  const service = EvaluatorOutcomeService.create({
    repository: ClickHouseMonitorPerformanceRepository.create({
      resolveClient: async (tenantId) => new ClickHouseEvaluationSession(clickhouse, tenantId),
    }),
  });
  return { service, attempts };
}

const countOf = (projectId: string) => ({
  projectId,
  evaluatorId: `${projectId}-monitor`,
  evaluatorType: "langevals/llm_boolean",
  runs: 3,
  errors: 1,
  skipped: 1,
  errorsByCode: [{ code: "timeout", count: 1 }],
  lastErrorAt: LAST_ERROR_AT,
});

describe("EvaluatorOutcomeService over the ClickHouse outcome read", () => {
  describe("when an organization has more than 50 projects", () => {
    /** @scenario "An organization with more than 50 projects gets its counts" */
    it.each([51, 3000])("answers every one of %i projects in the order given", async (count) => {
      const { service, statements, mostAtOnce } = fakeClickHouse();
      const projectIds = projectIdsOf(count).toReversed();

      const counts = await service.countEvaluatorOutcomes({
        projectIds,
        since: SINCE,
        until: UNTIL,
      });

      expect(counts).toEqual(projectIds.map(countOf));
      expect(statements).toHaveLength(Math.ceil(count / 50));
      expect(mostAtOnce()).toBe(1);
    });

    /** @scenario "Projects are read 50 at a time, one statement after another" */
    it("reads 120 projects in 3 set statements, not 120", async () => {
      const { service, statements, mostAtOnce } = fakeClickHouse();
      const projectIds = projectIdsOf(120);

      await service.countEvaluatorOutcomes({ projectIds, since: SINCE, until: UNTIL });

      expect(statements.map(({ tenants }) => tenants)).toEqual([
        projectIds.slice(0, 50),
        projectIds.slice(50, 100),
        projectIds.slice(100),
      ]);
      expect(mostAtOnce()).toBe(1);
      for (const { tenants, request } of statements) {
        expect(request.query).toContain("TenantId IN ({tenantIds:Array(String)})");
        expect(request.query).toMatch(
          /ORDER BY TenantId, EvaluatorId, ErrorCode\s+LIMIT \{limit:UInt32\} BY TenantId/,
        );
        expect(request.query_params).toMatchObject({ tenantIds: tenants, limit: 2000 });
        expect(request.clickhouse_settings).toEqual({
          max_bytes_before_external_group_by: "500000000",
          max_execution_time: 15,
        });
      }
    });
  });

  describe("when the store stops a read of more than one project at its limit", () => {
    /** @scenario "A set that hits its time limit is read again in halves" */
    it.each([
      TIMEOUT,
      { code: "160", type: "TOO_SLOW" },
      { code: "241", type: "MEMORY_LIMIT_EXCEEDED" },
    ])("answers from the halves, down to single projects ($type)", async (limit) => {
      const { service, statements, mostAtOnce } = fakeClickHouse({
        refuse: (tenants) => (tenants.length > 1 ? refusal(limit) : undefined),
      });
      const projectIds = projectIdsOf(5);
      const [a, b, c, d, e] = projectIds;

      const counts = await service.countEvaluatorOutcomes({
        projectIds,
        since: SINCE,
        until: UNTIL,
      });

      expect(counts).toEqual(projectIds.map(countOf));
      expect(statements.map(({ tenants }) => tenants)).toEqual([
        [a, b, c, d, e],
        [a, b, c],
        [a, b],
        [a],
        [b],
        [c],
        [d, e],
        [d],
        [e],
      ]);
      expect(mostAtOnce()).toBe(1);
      expect(
        statements.map(({ tenants, request }) => [tenants.length, request.retryOnTimeout]),
      ).toEqual(
        statements.map(({ tenants }) => [tenants.length, tenants.length > 1 ? false : undefined]),
      );
    });
  });

  describe("when the process's client times out a set of projects", () => {
    /** @scenario "A set that hits its time limit is read again in halves" */
    it("splits the set at once instead of retrying its timeout", async () => {
      const { service, attempts } = processClient({
        answer: (tenants) => (tenants.length > 1 ? refusal(TIMEOUT) : undefined),
      });
      const projectIds = projectIdsOf(2);

      const counts = await service.countEvaluatorOutcomes({
        projectIds,
        since: SINCE,
        until: UNTIL,
      });

      expect(counts).toEqual(projectIds.map(countOf));
      expect(attempts).toEqual([projectIds, [projectIds[0]], [projectIds[1]]]);
    });

    it("still retries a one-project read that times out once", async () => {
      let refused = false;
      const { service, attempts } = processClient({
        answer: () => {
          if (refused) return undefined;
          refused = true;
          return refusal(TIMEOUT);
        },
      });
      const projectIds = projectIdsOf(1);

      const counts = await service.countEvaluatorOutcomes({
        projectIds,
        since: SINCE,
        until: UNTIL,
      });

      expect(counts).toEqual(projectIds.map(countOf));
      expect(attempts).toEqual([projectIds, projectIds]);
    });
  });

  describe("when the store stops a one-project read at its time limit", () => {
    /** @scenario "One project that hits its time limit fails as it does today" */
    it("fails with the store's own timeout", async () => {
      const timeout = refusal(TIMEOUT);
      const { service, statements } = fakeClickHouse({ refuse: () => timeout });
      const projectIds = projectIdsOf(2);

      await expect(
        service.countEvaluatorOutcomes({ projectIds, since: SINCE, until: UNTIL }),
      ).rejects.toBe(timeout);
      expect(statements.map(({ tenants }) => tenants).at(-1)).toEqual([projectIds[0]]);
    });
  });

  describe("when the store refuses a set for any other reason", () => {
    /** @scenario "A set that fails for another reason is not read again" */
    it("fails at once without splitting the set", async () => {
      const failure = refusal({ code: "62", type: "SYNTAX_ERROR" });
      const { service, statements } = fakeClickHouse({ refuse: () => failure });

      await expect(
        service.countEvaluatorOutcomes({ projectIds: projectIdsOf(4), since: SINCE, until: UNTIL }),
      ).rejects.toBe(failure);
      expect(statements).toHaveLength(1);
    });
  });
});
