/**
 * @vitest-environment node
 * `lwql_floor`, `lwql_trace_ids` and the window's two dates are the twins' own parameters: a
 * request that names one is refused before anything runs, whatever the release flags say.
 * @see specs/lwql/dedup-floor.feature
 */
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

class RecordingExecutor extends LangWatchQLExecutorRepository {
  readonly sent: string[] = [];

  execute(request: LangWatchQLExecutionRequest): Promise<LangWatchQLExecutionResult> {
    this.sent.push(request.sql);
    return Promise.resolve({
      columns: [{ name: "n", type: "UInt64" }],
      rows: [{ n: "1" }],
      statistics: { elapsedMs: 1, rowsRead: 1, bytesRead: 0, rowsReturned: 1 },
    });
  }
}

const BOUNDED = "SELECT count() AS n FROM traces WHERE OccurredAt >= subtractDays(now(), 7)";

const casesFor = (name: string) => {
  const escaped = name.replace("_", "\\x5f");
  return [
    ["supplied in parameters", { sql: `${BOUNDED} LIMIT 1`, parameters: { [name]: "1970-01-01" } }],
    [
      "declared as a parameter",
      {
        sql: `SELECT count() AS n FROM traces WHERE OccurredAt >= {${name}:DateTime64(3)} LIMIT 1`,
      },
    ],
    ["assigned by an alias", { sql: `SELECT now() AS ${name}, count() AS n FROM traces LIMIT 1` }],
    [
      "assigned by an alias spelt with an escape",
      {
        sql: `SELECT now() AS \`${escaped}\`, count() AS n FROM traces LIMIT 1`,
      },
    ],
    [
      "assigned by a double-quoted alias spelt with an escape",
      { sql: `SELECT now() AS "${escaped}", count() AS n FROM traces LIMIT 1` },
      escaped,
    ],
    [
      "assigned by a double-quoted WITH name spelt with an escape",
      { sql: `WITH "${escaped}" AS (SELECT 1) SELECT count() AS n FROM traces LIMIT 1` },
      escaped,
    ],
    [
      "assigned by a WITH name",
      { sql: `WITH ${name} AS (SELECT 1) SELECT count() AS n FROM traces LIMIT 1` },
    ],
    ["assigned by SET", { sql: `${BOUNDED} LIMIT 1 SETTINGS param_${name} = '1970-01-01'` }],
  ].map(([label, request, refusedAs = name]) => ({ name, label, request, refusedAs })) as {
    name: string;
    label: string;
    request: { sql: string; parameters?: Record<string, unknown> };
    refusedAs: string;
  }[];
};

const CASES = [
  ...casesFor("lwql_floor"),
  ...casesFor("lwql_trace_ids"),
  ...casesFor("lwql_window_from"),
  ...casesFor("lwql_window_to"),
];

describe.each([
  ["both release flags off", false],
  ["both release flags on", true],
])("given %s", (_flags, isOn) => {
  /** @scenario "A request cannot supply, declare or assign a twin's own parameter" */
  /** @scenario "A caller cannot read the windowed twin directly" */
  it.each(CASES)("refuses $name $label before anything runs", async ({ request, refusedAs }) => {
    const executor = new RecordingExecutor();
    const service = LangWatchQLService.create({
      accessRefusals: TEST_ACCESS_REFUSALS,
      runTelemetry: TEST_RUN_TELEMETRY,
      placement: ADMIT_EVERY_PLACEMENT,
      executor,
      database: "analytics",
      releaseFlags: () => Promise.resolve(isOn),
    });

    const refusal = (await service
      .executeForProjects({
        projects: [{ id: "project-1", lwqlKey: "key-1" }],
        protections: {
          catalogue: EVERY_CATALOGUE_PERMISSION,
          canSeeCosts: true,
          canSeeCapturedInput: true,
          canSeeCapturedOutput: true,
        },
        ...request,
      })
      .catch((error: unknown) => error)) as {
      code?: string;
      httpStatus?: number;
      meta?: { parameters?: string[] };
    };

    expect(refusal.code).toBe("lwql_reserved_parameter_supplied");
    expect(refusal.httpStatus).toBe(400);
    expect(refusal.meta?.parameters).toContain(refusedAs);
    expect(executor.sent).toEqual([]);
  });
});
