/** Name lookups answered from a table, so a save-time address check never waits on a resolver. */
import dns from "node:dns/promises";

import { afterEach, beforeEach, type MockInstance, vi } from "vitest";

export type FakeDnsRecords = Record<string, { A?: string[]; AAAA?: string[] }>;

/** Registers the hooks for the calling file: each name resolves to its row, any other has none. */
export function answerDnsFrom(records: FakeDnsRecords = {}): void {
  let resolve: MockInstance | undefined;
  beforeEach(() => {
    resolve = vi.spyOn(dns, "resolve").mockImplementation((async (
      hostname: string,
      recordType: "A" | "AAAA",
    ) => {
      const answer = records[hostname]?.[recordType];
      if (!answer) {
        throw Object.assign(new Error(`query${recordType} ENOTFOUND ${hostname}`), {
          code: "ENOTFOUND",
        });
      }
      return answer;
    }) as never);
  });
  afterEach(() => resolve?.mockRestore());
}
