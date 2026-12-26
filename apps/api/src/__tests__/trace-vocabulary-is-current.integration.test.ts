/**
 * `trace-vocabulary.generated.json` must equal the names our code can write on a span, so staff
 * access never answers a name from a stale list. Regenerate with UPDATE_TRACE_VOCABULARY=1.
 * @vitest-environment node
 * Spec: modules/staff-access/specs/staff-access-functions-traces.feature
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import {
  composeTraceVocabulary,
  TRACE_VOCABULARY_PATH,
  type TraceVocabulary,
} from "./trace-vocabulary.fixture.ts";

const REGENERATE =
  "UPDATE_TRACE_VOCABULARY=1 VITEST_MAX_WORKERS=2 pnpm --filter @langwatch/platform-api test:integration src/__tests__/trace-vocabulary-is-current.integration.test.ts";

describe("given the trace vocabulary staff access answers names from", () => {
  let composed: TraceVocabulary;

  beforeAll(async () => {
    composed = await composeTraceVocabulary();
    if (process.env.UPDATE_TRACE_VOCABULARY === "1") {
      mkdirSync(dirname(TRACE_VOCABULARY_PATH), { recursive: true });
      writeFileSync(TRACE_VOCABULARY_PATH, `${JSON.stringify(composed, null, 2)}\n`);
    }
  }, 240_000);

  describe("when it is composed from the declarations and the source", () => {
    it("holds the routes and procedures the api answers", () => {
      expect(composed.restRoutes).toEqual(
        expect.arrayContaining(["POST /api/collector", "POST /api/otel/v1/traces"]),
      );
      expect(composed.restRoutes.length).toBeGreaterThan(500);
      expect(composed.trpcPaths).toContain("organization.createAndAssign");
      expect(composed.trpcPaths.length).toBeGreaterThan(500);
      expect(composed.uiRoutes.some((route) => route.startsWith("/:project/"))).toBe(true);
      expect(composed.uiRoutes).not.toContain("*");
    });

    it("holds a span name from every source it reads", () => {
      expect(composed.spanNames).toEqual(
        expect.arrayContaining([
          "AnalyticsService.getTimeseries",
          "EventSubscriber.handleBatch",
          "EventingClickHouseEventStore.storeEvents",
          "POST traces",
          "POST /worker/create",
          "ProjectionRouter.processStateProjectionBatch",
          "S3.PutObject",
          "ScenarioRunExportService.exportRuns",
          "browser.error",
          "clickhouse.query",
          "controlplane POST /api/internal/gateway/resolve-key",
          "langy.turn",
          "langy.worker.ready",
          "lw_gateway.chat_completions",
          "process gatewayDebits dispatch writeDebits",
          "process gatewayDebits evolve",
          "{event-sourcing/jobs}/queue",
        ]),
      );
    });

    it("holds our error classes and codes beside the library ones", () => {
      expect(composed.errorClasses).toEqual(
        expect.arrayContaining(["RequestValidationError", "SchemaFailure", "ZodError"]),
      );
      expect(composed.errorClasses.length).toBeGreaterThan(100);
      expect(composed.errorCodes).toEqual(
        expect.arrayContaining(["NOT_FOUND", "agent_error", "validation_error"]),
      );
    });
  });

  describe("when it is compared with the committed file", () => {
    it(`is current (regenerate with: ${REGENERATE})`, () => {
      const committed = JSON.parse(readFileSync(TRACE_VOCABULARY_PATH, "utf8")) as TraceVocabulary;
      expect(committed, `stale: regenerate with ${REGENERATE}`).toEqual(composed);
    });
  });
});
