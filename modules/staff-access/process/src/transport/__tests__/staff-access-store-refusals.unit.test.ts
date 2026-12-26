import { canonicalErrorFor } from "@langwatch/api/rest";
import {
  StaffObservabilityNotConfiguredError,
  StaffObservabilityStoreUnavailableError,
  StaffTracesNotConfiguredError,
  StaffTraceStoreUnavailableError,
} from "@langwatch/staff-access-contract";
import { describe, expect, it } from "vitest";

const SOME_TIPS = expect.arrayContaining([expect.any(String)]);

describe("given a store a staff function reads", () => {
  /** @scenario "A store that is not set up or does not answer is named to the caller" */
  it("names the store that is not configured, and what to set", () => {
    const { status, body } = canonicalErrorFor(
      new StaffObservabilityNotConfiguredError({ store: "logs" }),
    );
    expect(status).toBe(503);
    expect(body).toMatchObject({
      code: "staff_observability_not_configured",
      meta: { store: "logs" },
    });
    expect(JSON.stringify(body)).toContain("LOG_READER_ENDPOINT");
  });

  /** @scenario "A store that is not set up or does not answer is named to the caller" */
  it("names the store that did not answer, and why", () => {
    const { status, body } = canonicalErrorFor(
      new StaffObservabilityStoreUnavailableError({ store: "logs", reason: "unreachable" }),
    );
    expect(status).toBe(503);
    expect(body).toMatchObject({
      code: "staff_observability_store_unavailable",
      meta: { store: "logs", reason: "unreachable" },
      tips: SOME_TIPS,
    });
  });

  /** @scenario "A store that is not set up or does not answer is named to the caller" */
  it("does the same for the trace store", () => {
    const unset = canonicalErrorFor(new StaffTracesNotConfiguredError());
    const silent = canonicalErrorFor(new StaffTraceStoreUnavailableError({ reason: "timeout" }));
    expect(unset).toMatchObject({
      status: 503,
      body: { code: "staff_traces_not_configured", tips: SOME_TIPS },
    });
    expect(silent).toMatchObject({
      status: 503,
      body: {
        code: "staff_trace_store_unavailable",
        meta: { reason: "timeout" },
        tips: SOME_TIPS,
      },
    });
  });
});
