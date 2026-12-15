/** @see modules/experiment/specs/experiment-list-page.feature */
import { describe, expect, it } from "vitest";

import { loadRemainingPages } from "../experiment-list-pages.ts";

const pageOf = (offset: number, size: number, total: number) =>
  Array.from({ length: Math.max(0, Math.min(size, total - offset)) }, (_, index) => ({
    id: `e${offset + index}`,
  }));

describe("given a narrowed list read after its first page of 100", () => {
  /** @scenario A search reads the list in bounded pages, one after the other */
  it("asks for the further pages one at a time, never together", async () => {
    let inFlight = 0;
    let widest = 0;
    const offsets: number[] = [];
    const { rows } = await loadRemainingPages({
      total: 350,
      fetchPage: async (offset) => {
        offsets.push(offset);
        inFlight += 1;
        widest = Math.max(widest, inFlight);
        await Promise.resolve();
        inFlight -= 1;
        return pageOf(offset, 100, 350);
      },
    });
    expect(offsets).toEqual([100, 200, 300]);
    expect(widest).toBe(1);
    expect(rows).toHaveLength(250);
  });

  /** @scenario A search reads the list in bounded pages, one after the other */
  it("stops at 1,000 experiments, however many there are", async () => {
    const offsets: number[] = [];
    await loadRemainingPages({
      total: 5_000,
      fetchPage: (offset) => {
        offsets.push(offset);
        return Promise.resolve(pageOf(offset, 100, 5_000));
      },
    });
    expect(offsets).toEqual([100, 200, 300, 400, 500, 600, 700, 800, 900]);
  });

  /** @scenario A search reads the list in bounded pages, one after the other */
  it("asks for nothing more once the read is cancelled", async () => {
    const stop = new AbortController();
    const offsets: number[] = [];
    const read = loadRemainingPages({
      total: 1_000,
      signal: stop.signal,
      fetchPage: (offset) => {
        offsets.push(offset);
        stop.abort();
        return Promise.resolve(pageOf(offset, 100, 1_000));
      },
    });
    await expect(read).rejects.toBeDefined();
    expect(offsets).toEqual([100]);
  });

  /** @scenario A search reads the list in bounded pages, one after the other */
  it("asks for nothing when the first page held them all", async () => {
    const { rows } = await loadRemainingPages({
      total: 80,
      fetchPage: () => Promise.reject(new Error("no page was due")),
    });
    expect(rows).toEqual([]);
  });

  /** @scenario A search reads the list in bounded pages, one after the other */
  it("stops at a short page, as the list ended since the first read", async () => {
    const asked: number[] = [];
    const { rows } = await loadRemainingPages({
      total: 900,
      fetchPage: async (offset: number) => {
        asked.push(offset);
        return offset === 200 ? [1, 2, 3] : Array.from({ length: 100 }, () => 0);
      },
    });
    expect(asked).toEqual([100, 200]);
    expect(rows).toHaveLength(103);
  });

  /** @scenario A page that fails keeps what was read and can be tried again */
  it("keeps the pages read before a failing one", async () => {
    const result = await loadRemainingPages({
      total: 500,
      fetchPage: async (offset: number) => {
        if (offset === 300) throw new Error("down");
        return pageOf(offset, 100, 500);
      },
    });
    expect(result.failed).toBe(true);
    expect(result.rows.map((row) => row.id)).toEqual(
      Array.from({ length: 200 }, (_, index) => `e${100 + index}`),
    );
  });
});
