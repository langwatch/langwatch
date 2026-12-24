import { describe, expect, it } from "vitest";

import { hashOf, routeFromHash } from "../route.ts";

describe("the outbound console's address", () => {
  it("reads and writes a Slack channel and thread", () => {
    const route = routeFromHash({ hash: "#/slack/C0SIGNUPS/1760004000.000001" });
    expect(route).toEqual({ view: "slack", channel: "C0SIGNUPS", thread: "1760004000.000001" });
    expect(hashOf(route)).toBe("#/slack/C0SIGNUPS/1760004000.000001");
  });

  it("falls back to records for an empty or unknown address", () => {
    expect(routeFromHash({ hash: "" }).view).toBe("records");
    expect(routeFromHash({ hash: "#/nope" }).view).toBe("records");
    expect(routeFromHash({ hash: "#/faults/extra" })).toEqual({
      view: "faults",
      channel: "",
      thread: "",
    });
  });

  it("falls back to records for a malformed escape and still decodes a valid one", () => {
    const records = { view: "records", channel: "", thread: "" };
    expect(routeFromHash({ hash: "#/slack/%E0" })).toEqual(records);
    expect(routeFromHash({ hash: "#/nope/%" })).toEqual(records);
    expect(routeFromHash({ hash: "#/slack/%23signups" }).channel).toBe("#signups");
  });
});
