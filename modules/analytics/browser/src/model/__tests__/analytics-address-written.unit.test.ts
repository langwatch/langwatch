import { describe, expect, it } from "vitest";

import { addressNow, retireDrawnWrite } from "../analytics-address-written.ts";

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

describe("retireDrawnWrite", () => {
  const written = { from: draft, query: { editWidget: "new" } };

  it("keeps the write while the drawn address is still the one it came from", () => {
    const cell = { last: written };
    retireDrawnWrite({ cell, drawn: draft });
    expect(cell.last).toBe(written);
  });

  it("retires the write once it is drawn, so Back to the old address reads as it is", () => {
    const cell = { last: written };
    retireDrawnWrite({ cell, drawn: { params: draft.params, query: { editWidget: "new" } } });

    expect(cell.last).toBeNull();
    expect(addressNow({ reading: draft, written: cell.last })).toBe(draft);
  });
});
