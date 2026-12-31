import { describe, expect, it } from "vitest";

import { HandledError, TRANSIENT_REFUSAL_CODES, isTransientRefusal } from "../handled-error.ts";

class Refusal extends HandledError {
  constructor({ code, httpStatus }: { code: string; httpStatus: number }) {
    super(code, "Try again shortly", { httpStatus, fault: "platform" });
    this.name = "Refusal";
  }
}

describe("isTransientRefusal", () => {
  /** @scenario "The transient allowlist is declared once" */
  it("names exactly the sixteen refusal codes kept through the mask", () => {
    expect(TRANSIENT_REFUSAL_CODES).toHaveLength(16);
    expect(new Set(TRANSIENT_REFUSAL_CODES)).toEqual(
      new Set([
        "auth_human_check_unavailable",
        "clickhouse_overloaded",
        "clickhouse_unavailable",
        "connect_credential_pending",
        "data_privacy_rules_unavailable",
        "instant_eval_spend_not_recorded",
        "lwql_unavailable",
        "mcp_store_unavailable",
        "private_dataplane_unavailable",
        "private_model_endpoints_unavailable",
        "service_unavailable",
        "staff_observability_not_configured",
        "staff_observability_store_unavailable",
        "staff_trace_store_unavailable",
        "staff_traces_not_configured",
        "upgrade_in_progress",
      ]),
    );
  });

  /** @scenario "The transient allowlist is declared once" */
  it.each(TRANSIENT_REFUSAL_CODES)("answers yes for %s at 503", (code) => {
    expect(isTransientRefusal(new Refusal({ code, httpStatus: 503 }))).toBe(true);
  });

  /** @scenario "The transient allowlist is declared once" */
  it("answers no for a transient code at any other status", () => {
    expect(isTransientRefusal(new Refusal({ code: "service_unavailable", httpStatus: 500 }))).toBe(
      false,
    );
  });

  /** @scenario "The transient allowlist is declared once" */
  it("answers no for any other code at 503", () => {
    expect(isTransientRefusal(new Refusal({ code: "pool_drained", httpStatus: 503 }))).toBe(false);
  });
});
