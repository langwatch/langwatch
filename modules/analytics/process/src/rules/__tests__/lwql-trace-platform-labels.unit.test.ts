/** Spec: modules/trace/specs/trace-labels.feature */
import { describe, expect, it } from "vitest";

import { LWQL_VIEW_CATALOG } from "../lwql-view-catalog.rules.ts";

describe("the trace_platform_labels view", () => {
  /** @scenario "The LangWatchQL catalogue lists the trace_platform_labels view" */
  it("reads trace_labels, keyed by tenant and trace", () => {
    const view = LWQL_VIEW_CATALOG.find((entry) => entry.name === "trace_platform_labels");

    expect(view?.sourceTable).toBe("trace_labels");
    expect(view?.joinKeys).toEqual(["TenantId", "TraceId"]);
  });
});
