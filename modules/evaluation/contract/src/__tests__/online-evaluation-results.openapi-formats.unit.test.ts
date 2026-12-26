/**
 * How the results routes publish their times, so a generated client can hold them.
 * @see modules/evaluation/specs/online-evaluation-results-api.feature
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  onlineEvaluationBatchesSchema,
  onlineEvaluationLatestResultsSchema,
  onlineEvaluationResultsSchema,
  onlineEvaluationSummariesSchema,
} from "../evaluation.performance.ts";
import { onlineEvaluationRestResultsQuerySchema } from "../online-evaluation-results-rest.ts";

const INT64 = { type: "integer", format: "int64" };
const NULLABLE_INT64 = { anyOf: [INT64, { type: "null" }] };
const WINDOW = { properties: { start: INT64, end: INT64 } };

const answered = (schema: z.ZodType) => z.toJSONSchema(schema, { io: "output" });

describe("given the results routes as the REST API publishes them", () => {
  /** @scenario "Times keep their size in a generated client" */
  it("publishes every epoch-millisecond time of an answer as a 64-bit integer", () => {
    expect(answered(onlineEvaluationSummariesSchema)).toMatchObject({
      properties: {
        window: WINDOW,
        evaluations: {
          items: { properties: { cappedUntil: NULLABLE_INT64, lastRunAt: NULLABLE_INT64 } },
        },
      },
    });
    expect(answered(onlineEvaluationResultsSchema)).toMatchObject({
      properties: {
        window: WINDOW,
        series: { items: { properties: { start: INT64 } } },
        versions: { items: { properties: { firstRunAt: INT64, lastRunAt: INT64 } } },
      },
    });
    expect(answered(onlineEvaluationLatestResultsSchema)).toMatchObject({
      properties: { results: { items: { properties: { occurredAt: INT64 } } } },
    });
    expect(answered(onlineEvaluationBatchesSchema)).toMatchObject({
      properties: {
        batches: {
          items: {
            properties: {
              periodStart: INT64,
              periodEnd: INT64,
              startedAt: INT64,
              finishedAt: NULLABLE_INT64,
            },
          },
        },
      },
    });
  });

  /** @scenario "Times keep their size in a generated client" */
  it("publishes the window a request names as 64-bit integers", () => {
    const asked = z.toJSONSchema(onlineEvaluationRestResultsQuerySchema, { io: "output" });

    expect(asked).toMatchObject(WINDOW);
  });
});
