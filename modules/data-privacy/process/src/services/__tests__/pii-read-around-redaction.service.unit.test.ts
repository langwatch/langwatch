/**
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { describe, expect, it, vi } from "vitest";

import { PiiReadAroundRedactionService } from "../pii-read-around-redaction.service.ts";
import type { ReadAroundResult } from "../pii-read-around.service.ts";

const ORGANIZATION = { organizationId: "org-1", projectId: "project-1" };

/** What is counted for a batch the finder answered as given. */
async function countedFor(result: Partial<ReadAroundResult>) {
  const countUnsent = vi.fn();
  const service = PiiReadAroundRedactionService.create({
    finder: {
      findPersonalData: async () => ({
        source: "model",
        sentCharacters: 0,
        callDurationsMs: [],
        billed: [[]],
        unanswered: [],
        findings: [[]],
        ...result,
      }),
    },
    counts: { count: async () => undefined },
    model: {
      countUnsent,
      routingOf: async () => ({ kind: "model", ...ORGANIZATION, priced: false }),
    },
    spend: {
      countUnusedAnswer: async () => undefined,
      record: async () => ({ billed: false, mayLand: false }),
    },
  });
  await service.clear({
    ...ORGANIZATION,
    items: [{ text: "a", isNameExempt: false }],
    patterns: [],
  });
  return countUnsent.mock.calls.flat();
}

describe("PiiReadAroundRedactionService", () => {
  /** @scenario "The stretches masked without the model are counted" */
  it.each([
    ["over_limit", "daily_limit"],
    ["unavailable", "daily_spend_unread"],
  ] as const)("counts the stretches without an answer when %s", async (source, outcome) => {
    const batch = { source, billed: [["kept"]], unanswered: ["abc", "de"] };

    expect(await countedFor(batch)).toEqual([
      { ...ORGANIZATION, texts: 2, characters: 5, outcome },
    ]);
  });

  it("counts a batch whose answers were all kept as held", async () => {
    expect(await countedFor({ billed: [["kept"]] })).toEqual([
      { ...ORGANIZATION, texts: 1, characters: 4, outcome: "held" },
    ]);
  });
});
