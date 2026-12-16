/**
 * The request's Postgres row skips an event accepted before the last one it folded. Owners finish
 * at the same moment on several workers, so a command outside the request's lane loses progress.
 */
import { describe, expect, it } from "vitest";

import { buildTraceErasurePipeline } from "../trace-removal.pipeline.ts";

const pipeline = buildTraceErasurePipeline({
  store: {} as never,
  requests: {} as never,
  job: {} as never,
  recovery: {} as never,
  marking: {} as never,
  notifications: {} as never,
});

describe("given the erasure requests' pipeline", () => {
  describe("when its commands are registered", () => {
    /** @scenario Owners that finish at the same moment are all counted */
    it.each(pipeline.commands.map(({ definition }) => [definition.name, definition] as const))(
      "%s runs in the request's own lane",
      (_name, definition) => {
        expect(definition.options?.serializeByAggregate).toBe(true);
      },
    );
  });
});
