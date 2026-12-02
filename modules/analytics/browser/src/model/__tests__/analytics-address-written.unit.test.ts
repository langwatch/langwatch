import { describe, expect, it } from "vitest";

import { addressNow } from "../analytics-address-written.ts";

const draft = { params: { dashboardId: "new" }, query: { addBlock: "open" } };

describe("addressNow", () => {
  it("answers the query just written while the drawn reading is still the one it came from", () => {
    const written = { from: draft, query: { editWidget: "new" } };
    expect(addressNow({ reading: draft, written })).toEqual({
      params: { dashboardId: "new" },
      query: { editWidget: "new" },
    });
  });

  it("answers the drawn reading once the address has moved on", () => {
    const written = { from: draft, query: { editWidget: "new" } };
    const moved = { params: { dashboardId: "new" }, query: { range: "7d" } };
    expect(addressNow({ reading: moved, written })).toBe(moved);
  });

  it("answers the drawn reading when nothing was written", () => {
    expect(addressNow({ reading: draft, written: null })).toBe(draft);
  });
});
