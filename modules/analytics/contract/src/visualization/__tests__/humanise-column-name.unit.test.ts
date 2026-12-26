/**
 * A result column's name as the words an insight's chart titles an axis with, when Langy
 * wrote no title of its own.
 * @see modules/insight/specs/insight-inbox.feature
 */
import { describe, expect, it } from "vitest";

import { humaniseColumnName } from "../humanise-column-name.ts";

describe("humaniseColumnName", () => {
  describe("given a column named for a measure and its unit", () => {
    /** @scenario "A chart without a label shows the measure in words" */
    it.each([
      ["p95_seconds", "p95 (seconds)"],
      ["error_rate_pct", "Error rate (%)"],
      ["avg_cost_usd", "Avg cost (USD)"],
      ["duration_ms", "Duration (ms)"],
      ["queue_wait_ns", "Queue wait (ns)"],
      ["success_percent", "Success (%)"],
      ["trace_count", "Trace (count)"],
      ["output_tokens", "Output (tokens)"],
    ])("reads %s as %s", (name, words) => {
      expect(humaniseColumnName(name)).toBe(words);
    });
  });

  describe("given a column named in camelCase", () => {
    /** @scenario "A chart without a label shows the measure in words" */
    it.each([
      ["totalCost", "Total cost"],
      ["p99LatencyMs", "p99 latency (ms)"],
      ["avgCostUSD", "Avg cost (USD)"],
    ])("reads %s as %s", (name, words) => {
      expect(humaniseColumnName(name)).toBe(words);
    });
  });

  describe("given a column with no unit", () => {
    it.each([
      ["errors", "Errors"],
      ["count", "Count"],
      ["llm_calls", "LLM calls"],
      ["TenantId", "Tenant ID"],
      ["p50", "p50"],
    ])("reads %s as %s", (name, words) => {
      expect(humaniseColumnName(name)).toBe(words);
    });
  });

  describe("given a name with no words in it", () => {
    it("returns the name as it is", () => {
      expect(humaniseColumnName("__")).toBe("__");
    });
  });
});
