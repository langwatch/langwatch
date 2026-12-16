/**
 * The reader role's connection cap, derived from what a burst can hold in flight.
 * @see specs/analytics/lwql-heavy-and-burst-resilience.feature
 */
import { DEFAULT_LWQL_RESOURCE_LIMITS } from "@langwatch/analytics-contract/langwatch-ql-limits";
import { describe, expect, it } from "vitest";

import { LangWatchQLPostgresViewsService } from "../langwatch-ql-postgres-views.service.ts";

const postgresViews = LangWatchQLPostgresViewsService.create();

describe("given the reader role's connection limit", () => {
  describe("when every replica runs the cap's statements, each naming a table twice", () => {
    /** @scenario "The reader role's connection cap clears the connections a burst can hold" */
    it("covers all of them", () => {
      const replicas = 2;
      const burst = replicas * DEFAULT_LWQL_RESOURCE_LIMITS.maxConcurrentQueriesForUser * 2;

      expect(postgresViews.readerConnectionLimit({ replicas })).toBeGreaterThan(burst);
    });
  });
});
