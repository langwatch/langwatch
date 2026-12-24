/**
 * @vitest-environment node
 * The service sends a run and its completeness report to the unjoined twin by one rule, and with
 * the join while the twin is not readable yet.
 * @see modules/analytics/specs/lwql-unused-join.feature
 */
import {
  LangWatchQLProvisioningIncompleteError,
  LangWatchQLUnavailableError,
} from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import {
  ADMIT_EVERY_PLACEMENT,
  TEST_ACCESS_REFUSALS,
  TEST_RUN_TELEMETRY,
} from "../../app/__tests__/analytics.fixture.ts";
import {
  LangWatchQLExecutorRepository,
  type LangWatchQLExecutionRequest,
  type LangWatchQLExecutionResult,
} from "../../repositories/langwatch-ql-executor.repository.ts";
import { LangWatchQLService } from "../langwatch-ql.service.ts";
import { EVERY_CATALOGUE_PERMISSION } from "./lwql-catalogue-access.fixture.ts";

const VIEW = "coding_session_events";
const TWIN = `${VIEW}__unjoined`;
const PERIOD =
  "WHERE TimeUnixMs >= {dashboard_context_period_start:DateTime} " +
  "AND TimeUnixMs < {dashboard_context_period_end:DateTime}";
const PLAIN_SQL = `SELECT count() AS n FROM ${VIEW} ${PERIOD}`;
const ATTRIBUTES_SQL = `SELECT Attributes['agent.name'] AS agent, count() AS n FROM ${VIEW} ${PERIOD} GROUP BY agent`;

/** Answers every statement but one naming the twin, which it refuses with `refusal` when given. */
class TwinlessExecutor extends LangWatchQLExecutorRepository {
  readonly sent: string[] = [];

  constructor(private readonly refusal?: Error) {
    super();
  }

  execute(request: LangWatchQLExecutionRequest): Promise<LangWatchQLExecutionResult> {
    this.sent.push(request.sql);
    if (this.refusal && request.sql.includes(TWIN)) return Promise.reject(this.refusal);
    return Promise.resolve({
      columns: [{ name: "n", type: "UInt64" }],
      rows: [{ n: "3" }],
      statistics: { elapsedMs: 1, rowsRead: 3, bytesRead: 0, rowsReturned: 1 },
    });
  }
}

async function run({ sql, executor }: { sql: string; executor: LangWatchQLExecutorRepository }) {
  const service = LangWatchQLService.create({
    accessRefusals: TEST_ACCESS_REFUSALS,
    runTelemetry: TEST_RUN_TELEMETRY,
    placement: ADMIT_EVERY_PLACEMENT,
    executor,
    database: "analytics",
  });
  return service.executeForProjects({
    projects: [{ id: "project-1", lwqlKey: "key-1" }],
    protections: {
      catalogue: EVERY_CATALOGUE_PERMISSION,
      canSeeCosts: true,
      canSeeCapturedInput: true,
      canSeeCapturedOutput: true,
    },
    sql,
    timeWindow: { start: "2026-02-01T00:00:00.000Z", end: "2026-02-04T00:00:00.000Z" },
  });
}

describe("given a windowed statement over coding_session_events", () => {
  /** @scenario "The completeness report leaves out the join by the same rule" */
  it("reads the statement and its report from the unjoined twin when it reads no Attributes", async () => {
    const executor = new TwinlessExecutor();

    const { completeness } = await run({ sql: PLAIN_SQL, executor });

    expect(executor.sent).toHaveLength(2);
    expect(executor.sent[0]).toContain(`FROM ${TWIN} AS ${VIEW} WHERE`);
    expect(executor.sent[1]).toContain(`${TWIN} AS ${VIEW} WHERE`);
    expect(completeness).toMatchObject({ total: 3 });
  });

  /** @scenario "The completeness report leaves out the join by the same rule" */
  it("joins for a statement that reads Attributes, and not for its report", async () => {
    const executor = new TwinlessExecutor();

    await run({ sql: ATTRIBUTES_SQL, executor });

    expect(executor.sent).toHaveLength(2);
    expect(executor.sent[0]).toContain(`${VIEW}__floor(`);
    expect(executor.sent[0]).not.toContain(TWIN);
    expect(executor.sent[1]).toContain(`${TWIN} AS ${VIEW} WHERE`);
  });
});

describe("given a deployment whose unjoined twin is not readable yet", () => {
  /** @scenario "A read the unjoined twin cannot answer yet is sent with its join" */
  it.each([
    ["missing", new LangWatchQLUnavailableError()],
    ["not granted", new LangWatchQLProvisioningIncompleteError()],
  ])("answers with the join while the twin is %s", async (_, refusal) => {
    const executor = new TwinlessExecutor(refusal);

    const { rows, completeness } = await run({ sql: PLAIN_SQL, executor });

    expect(rows).toEqual([{ n: "3" }]);
    expect(completeness).toMatchObject({ total: 3 });
    // The floored view with its join answers, as before the twin existed, for run and report alike.
    expect(executor.sent.map((sql) => sql.includes(TWIN))).toEqual([true, false, true, false]);
    expect(executor.sent[1]).toContain(`${VIEW}__floor(`);
    expect(executor.sent[3]).toContain(`${VIEW}__floor(`);
  });

  /** @scenario "A read the unjoined twin cannot answer yet is sent with its join" */
  it("does not try again when the refusal is one a retry clears", async () => {
    const executor = new TwinlessExecutor(new LangWatchQLUnavailableError({ retryable: true }));

    const refusal = await run({ sql: PLAIN_SQL, executor }).catch((error: unknown) => error);

    expect(refusal).toMatchObject({ code: "lwql_unavailable" });
    expect(executor.sent).toHaveLength(1);
  });
});
