/**
 * Which failed reads a retry can clear: only the known passing ones, never a guess.
 * @see specs/lwql/isolation.feature
 */
import {
  ClickHouseUnavailableError,
  LangWatchQLUnavailableError,
} from "@langwatch/analytics-contract";
import { PrivateDataplaneUnavailableError } from "@langwatch/process-stores";
import { describe, expect, it } from "vitest";

import { isPassingReadFailure } from "../lwql-passing-failure.rules.ts";

const routeVariableMissing = new PrivateDataplaneUnavailableError({
  organizationId: "org-1",
  kind: "clickhouse",
  variable: "CLICKHOUSE_URL__org-1",
  problem: "missing",
});

const withCode = (message: string, code: string) => Object.assign(new Error(message), { code });

/** A proxy's answer when nothing behind it answered, as the driver reports it. */
const withStatus = (field: "statusCode" | "status", value: number) =>
  Object.assign(new Error(`Request failed with status ${value}`), { [field]: value });

describe("isPassingReadFailure", () => {
  describe("when the read failed for a reason a retry can clear", () => {
    /** @scenario "A gate read that a retry can clear is refused as passing" */
    it.each([
      ["a refused connection", withCode("connect ECONNREFUSED 10.0.0.1:6379", "ECONNREFUSED")],
      ["a dropped connection", withCode("socket hang up", "ECONNRESET")],
      ["the driver's timeout", new Error("Timeout error.")],
      ["a proxy's 502 as statusCode", withStatus("statusCode", 502)],
      ["a proxy's 503 as status", withStatus("status", 503)],
      ["a ClickHouse outage", new ClickHouseUnavailableError()],
      ["a refusal marked retryable", new LangWatchQLUnavailableError({ retryable: true })],
      [
        "an unreachable pushed server",
        new LangWatchQLUnavailableError({ reasons: [new ClickHouseUnavailableError()] }),
      ],
    ])("answers yes for %s", (_case, error) => {
      expect(isPassingReadFailure(error)).toBe(true);
    });
  });

  describe("when the read failed for a lasting or unknown reason", () => {
    /** @scenario "A gate read that fails for a lasting reason is not refused as passing" */
    it.each([
      ["a missing private route variable", routeVariableMissing],
      ["a 500 from behind the proxy", withStatus("statusCode", 500)],
      ["a lasting unavailable refusal", new LangWatchQLUnavailableError()],
      ["an unrecognised error", new Error("tenant has no known organisation")],
      ["a thrown non-error", "boom"],
    ])("answers no for %s", (_case, error) => {
      expect(isPassingReadFailure(error)).toBe(false);
    });
  });
});
