/**
 * The refusal a read gets when its ClickHouse never answered: a 503 the caller may retry.
 * Spec: specs/private-dataplane/clickhouse-routing.feature
 */
import { describe, expect, it } from "vitest";

import { UnavailableRefusal } from "../clickhouse-member.ts";

describe("given a read whose ClickHouse never answered", () => {
  describe("when the routed client refuses it", () => {
    /** @scenario "A read whose ClickHouse never answers fails once as clickhouse_unavailable" */
    it("answers the retryable 503 clickhouse_unavailable, keeping the timeout as its reason", () => {
      const timeout = new Error("Timeout error.");

      const refusal = new UnavailableRefusal().create({ cause: timeout });

      expect(refusal).toMatchObject({
        code: "clickhouse_unavailable",
        httpStatus: 503,
        retryable: true,
        reasons: [timeout],
      });
    });
  });
});
