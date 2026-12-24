/**
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { describe, expect, it, vi } from "vitest";

import { PiiReadAroundRedactionService } from "../pii-read-around-redaction.service.ts";
import type { ReadAroundResult } from "../pii-read-around.service.ts";
import type { PiiRoutingRefusal } from "../pii-redaction-model-routing.service.ts";

const ORGANIZATION = { organizationId: "org-1", projectId: "project-1" };

/** What is counted for a batch the finder answered as given. */
async function countedFor(result: Partial<ReadAroundResult>, refusal?: PiiRoutingRefusal) {
  const countUnsent = vi.fn();
  const countRefused = vi.fn();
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
      countRefused,
      routingOf: async () =>
        refusal
          ? { kind: "local_masks", refusal }
          : { kind: "model", ...ORGANIZATION, priced: false },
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
  return [...countUnsent.mock.calls, ...countRefused.mock.calls].flat();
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

  /** @scenario "The stretches masked without the model are counted" */
  it("counts a refused batch by all its stretches, not by its whole text", async () => {
    const refusal = {
      kind: "financing_capped",
      organizationId: "org-1",
      firstInAMinute: false,
    } as const;
    const batch = { source: "refused", billed: [["kept"]], unanswered: ["abc"] } as const;

    expect(await countedFor(batch, refusal)).toEqual([
      { projectId: "project-1", refusal, texts: 2, characters: 7 },
    ]);
  });

  it("counts a batch whose answers were all kept as held", async () => {
    expect(await countedFor({ billed: [["kept"]] })).toEqual([
      { ...ORGANIZATION, texts: 1, characters: 4, outcome: "held" },
    ]);
  });
});
