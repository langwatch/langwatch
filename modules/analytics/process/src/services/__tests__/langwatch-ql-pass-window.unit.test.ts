/**
 * @vitest-environment node
 * A pass with a window reads from the window's start only, so a stored statement with no time
 * bound runs as a bounded read even while the required time range is on (ADR-244).
 * @see modules/evaluation/specs/online-evaluation-test-it.feature
 */
import type { LangWatchQLPass } from "@langwatch/analytics-contract";
import { HandledError } from "@langwatch/handled-error";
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
import type { LangWatchQLFlagLookup } from "../langwatch-ql-release-flags.service.ts";
import { LangWatchQLService } from "../langwatch-ql.service.ts";
import { EVERY_CATALOGUE_PERMISSION } from "./lwql-catalogue-access.fixture.ts";

const PROJECT = { id: "project-1", lwqlKey: "key-1" };
const FROM_MS = Date.UTC(2026, 11, 6, 12, 0, 0);
const UNBOUNDED = "SELECT TraceId, ComputedInput AS input FROM traces";
const REQUIRE_ON: LangWatchQLFlagLookup = ({ flag }) =>
  Promise.resolve(flag === "release_lwql_require_time_bound");

class RecordingExecutor extends LangWatchQLExecutorRepository {
  readonly sent: string[] = [];

  execute(request: LangWatchQLExecutionRequest): Promise<LangWatchQLExecutionResult> {
    this.sent.push(request.sql);
    return Promise.resolve({
      columns: [{ name: "TraceId", type: "String" }],
      rows: [{ TraceId: "trace-1" }],
      statistics: { elapsedMs: 1, rowsRead: 1, bytesRead: 0, rowsReturned: 1 },
    });
  }
}

const KEYS: LangWatchQLPass = { kind: "keys", keyColumns: [], limit: 6 };

function runPass({ window, pass = KEYS }: { window?: { fromMs: number }; pass?: LangWatchQLPass }) {
  const executor = new RecordingExecutor();
  const service = LangWatchQLService.create({
    accessRefusals: TEST_ACCESS_REFUSALS,
    runTelemetry: TEST_RUN_TELEMETRY,
    placement: ADMIT_EVERY_PLACEMENT,
    executor,
    database: "analytics",
    releaseFlags: REQUIRE_ON,
  });
  const run = service.executePass({
    project: PROJECT,
    protections: {
      catalogue: EVERY_CATALOGUE_PERMISSION,
      canSeeCapturedInput: true,
      canSeeCapturedOutput: true,
    },
    sql: UNBOUNDED,
    pass,
    ...(window ? { window } : {}),
    isInstantEvalsEnabled: false,
  });
  return { run, executor };
}

describe("LangWatchQLService.executePass with a window", () => {
  describe("given a statement with no time bound and the required time range on", () => {
    /** @scenario "A windowed pass cuts every view at its time column" */
    it("runs the pass with every view cut at the window's start", async () => {
      const { run, executor } = runPass({ window: { fromMs: FROM_MS } });

      const result = await run;

      expect(result.rows).toEqual([{ TraceId: "trace-1" }]);
      expect(executor.sent).toHaveLength(1);
      expect(executor.sent[0]).toContain(`fromUnixTimestamp64Milli(toInt64(${FROM_MS}))`);
    });

    /** @scenario "A windowed pass reads the trace-ids twin inside its window" */
    it("reads a page through the trace-ids twin, still cut at the window's start", async () => {
      const { run, executor } = runPass({
        window: { fromMs: FROM_MS },
        pass: { kind: "page", traceIds: ["trace-1"] },
      });

      await run;

      expect(executor.sent).toHaveLength(1);
      expect(executor.sent[0]).toMatch(
        /FROM \(SELECT \* FROM traces__ids\(lwql_trace_ids = .+?\) AS traces WHERE .*toInt64\(1\d+\)/s,
      );
    });

    it("refuses the same pass without a window, sending nothing", async () => {
      const { run, executor } = runPass({});

      const error = await run.then(
        () => undefined,
        (caught: unknown) => caught,
      );

      expect(HandledError.isHandled(error) ? error.code : undefined).toBe("lwql_not_permitted");
      expect(executor.sent).toEqual([]);
    });

    /** @scenario "A windowed pass cuts every view at its time column" */
    it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
      "treats a window starting at %s as no window and refuses the pass",
      async (fromMs) => {
        const { run, executor } = runPass({ window: { fromMs } });

        const error = await run.then(
          () => undefined,
          (caught: unknown) => caught,
        );

        expect(HandledError.isHandled(error) ? error.code : undefined).toBe("lwql_not_permitted");
        expect(executor.sent).toEqual([]);
      },
    );
  });
});
