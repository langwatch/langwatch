/**
 * Which attributes a trace filter reads.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import { describe, expect, it } from "vitest";

import { filterFieldAttributes } from "../trace-filter-attributes.ts";

describe("given a filter on what an event recorded", () => {
  /** @scenario "A search narrowed by a restricted attribute is refused" */
  it("names a key with its record and alone, its dots read and as sent", () => {
    const names = ["event.metrics.a.b", "event.metrics.a·b", "a.b", "a·b"];

    expect(filterFieldAttributes({ field: "events.metrics.key", names: ["a·b"] })).toEqual(names);
    expect(
      filterFieldAttributes({ field: "events.metrics.value", key: "vote_cast", subkey: "a·b" }),
    ).toEqual([...names, "event.type"]);
    expect(filterFieldAttributes({ field: "events.event_details.key", names: ["reason"] })).toEqual(
      ["event.details.reason", "reason"],
    );
  });
});
