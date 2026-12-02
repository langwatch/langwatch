import { describe, expect, it } from "vitest";

import { LiveAddress } from "../analytics-address-written.ts";

const draft = { params: { dashboardId: "new" }, query: { addBlock: "open" } };
const editing = { params: { dashboardId: "new" }, query: { editWidget: "new" } };
const older = { params: { dashboardId: "board_1" }, query: {} };

/** An address drawn at the draft, with "Add a widget" writing the editor's key. */
function drawnAtDraftThenWritten(): LiveAddress {
  const address = new LiveAddress();
  address.drew(draft);
  address.wrote({ from: draft, query: editing.query });
  return address;
}

describe("LiveAddress", () => {
  it("answers the query just written while the drawn address is still the one it came from", () => {
    expect(drawnAtDraftThenWritten().now(draft)).toEqual(editing);
  });

  it("answers the drawn address when nothing was written", () => {
    const address = new LiveAddress();
    address.drew(draft);
    expect(address.now(draft)).toBe(draft);
  });

  it("answers the fallback before any render was drawn", () => {
    expect(new LiveAddress().now(draft)).toBe(draft);
  });

  it("retires the write once drawn, so a query-only Back to its origin reads as it is", () => {
    const address = drawnAtDraftThenWritten();
    address.drew(editing);
    address.drew(draft);
    expect(address.now(draft)).toBe(draft);
  });

  it("answers where Back went for a host drawn before it, as a store awaiting the server is", () => {
    const address = drawnAtDraftThenWritten();
    address.drew(older);
    expect(address.now(draft)).toBe(older);
  });

  it("answers a write from a host an older render made, against the address drawn now", () => {
    const address = new LiveAddress();
    address.drew(draft);
    const picked = { params: draft.params, query: { addBlock: "open", pick: "chart" } };
    address.drew(picked);
    address.wrote({ from: draft, query: editing.query });
    expect(address.now(draft)).toEqual(editing);
  });

  it("keeps a write from a host a newer render made, once the mount records that render", () => {
    const address = new LiveAddress();
    address.drew(older);
    address.wrote({ from: draft, query: editing.query });
    address.drew(draft);
    expect(address.now(draft)).toEqual(editing);
  });

  it("keeps a later write while the router draws the one it built on", () => {
    const address = drawnAtDraftThenWritten();
    const closed = { params: draft.params, query: { editWidget: "new", pick: "chart" } };
    address.wrote({ from: draft, query: closed.query });
    address.drew(editing);
    expect(address.now(editing)).toEqual(closed);
    address.drew(closed);
    expect(address.now(closed)).toBe(closed);
  });

  it("holds nothing for a write that leaves the drawn query as it is", () => {
    const address = new LiveAddress();
    address.drew(older);
    address.wrote({ from: draft, query: { ...older.query, addBlock: void 0 } });
    address.drew(draft);
    expect(address.now(draft)).toBe(draft);
  });

  it("drops the write when the host navigates", () => {
    const address = drawnAtDraftThenWritten();
    address.navigated();
    expect(address.now(draft)).toBe(draft);
  });
});
