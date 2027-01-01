/**
 * The request's Postgres row skips an event accepted before the last one it folded. Owners finish
 * at the same moment on several workers, so a command outside the request's lane loses progress.
 */
import { describe, expect, it } from "vitest";

import { TRACE_ERASURE_FIRST_RUN_MS } from "../../rules/trace-removal.rules.ts";
import { buildTraceErasurePipeline } from "../trace-removal.pipeline.ts";

const pipeline = buildTraceErasurePipeline({
  store: {} as never,
  requests: {} as never,
  job: {} as never,
  recovery: {} as never,
  marking: {} as never,
  notifications: {} as never,
  alerts: {} as never,
  priorEvents: async () => [],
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

  describe("when traces are marked for deletion", () => {
    /** @scenario The erasure starts only once every process knows of it */
    it.each(["eraseMarkedTraces", "eraseMarkedTraceMedia"])(
      "%s runs 90 seconds later, when every process knows of the mark",
      (name) => {
        expect(pipeline.eventSubscribers.get(name)?.options?.delay).toBe(
          TRACE_ERASURE_FIRST_RUN_MS,
        );
        expect(TRACE_ERASURE_FIRST_RUN_MS).toBe(90_000);
      },
    );
  });
});
