/**
 * How an insight's REST shape spells its numbers, so a generated client keeps every digit.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { insightEntrySchema } from "../insight.ts";

const INT64 = { type: "integer", format: "int64" };
const NULLABLE_INT64 = { anyOf: [INT64, { type: "null" }] };

describe("given an insight as the REST API publishes it", () => {
  const published = z.toJSONSchema(insightEntrySchema, { io: "output" });

  /** @scenario "Timestamps and replay values keep their precision in a generated client" */
  it("publishes every epoch-millisecond time as a 64-bit integer", () => {
    expect(published).toMatchObject({
      properties: {
        filedAt: INT64,
        renewedAt: NULLABLE_INT64,
        seenAt: NULLABLE_INT64,
        archivedAt: NULLABLE_INT64,
        keptAt: NULLABLE_INT64,
        postponedUntil: NULLABLE_INT64,
      },
    });
  });

  /** @scenario "Timestamps and replay values keep their precision in a generated client" */
  it("publishes the replay window as 64-bit integers and a numeric parameter as a double", () => {
    expect(published).toMatchObject({
      properties: {
        replay: {
          anyOf: [
            {
              properties: {
                start: INT64,
                end: INT64,
                parameters: {
                  additionalProperties: {
                    anyOf: [
                      { type: "string" },
                      { type: "number", format: "double" },
                      { type: "boolean" },
                    ],
                  },
                },
              },
            },
            { type: "null" },
          ],
        },
      },
    });
  });
});
