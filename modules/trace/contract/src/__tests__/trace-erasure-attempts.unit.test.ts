import { describe, expect, it } from "vitest";

import { isErasureRetried, TRACE_ERASURE_CHUNK_ATTEMPTS } from "../trace.ts";

const refused = new Error("the store refused the delete");
const stillRunning = Object.assign(new Error("the delete still runs"), { waiting: true });

describe("isErasureRetried", () => {
  it("retries a failure until its last attempt", () => {
    const last = TRACE_ERASURE_CHUNK_ATTEMPTS;

    expect(isErasureRetried({ error: refused })).toBe(true);
    expect(isErasureRetried({ error: refused, deliveryAttempt: last - 1 })).toBe(true);
    expect(isErasureRetried({ error: refused, deliveryAttempt: last })).toBe(false);
  });

  it("always waits for a delete that still runs, also under an error that wraps it", () => {
    const wrapped = new Error("the repository failed", { cause: stillRunning });
    const deliveryAttempt = TRACE_ERASURE_CHUNK_ATTEMPTS + 5;

    expect(isErasureRetried({ error: stillRunning, deliveryAttempt })).toBe(true);
    expect(isErasureRetried({ error: wrapped, deliveryAttempt })).toBe(true);
  });
});
