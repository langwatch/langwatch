/**
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { describe, expect, it, vi } from "vitest";

import { PiiReadAroundRedactionService } from "../pii-read-around-redaction.service.ts";
import type { ReadAroundResult } from "../pii-read-around.service.ts";
import type { PiiRoutingRefusal } from "../pii-redaction-model-routing.service.ts";

type Dependencies = Parameters<typeof PiiReadAroundRedactionService.create>[0];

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

/** The service over a finder and a spend a test drives, for an organization LangWatch pays for. */
function redactionOver({
  findPersonalData,
  record = async () => ({ billed: true, mayLand: false }),
}: Pick<Dependencies["finder"], "findPersonalData"> &
  Partial<Pick<Dependencies["spend"], "record">>) {
  const countUnusedAnswer = vi.fn();
  const service = PiiReadAroundRedactionService.create({
    finder: { findPersonalData },
    counts: { count: async () => undefined },
    model: {
      countUnsent: vi.fn(),
      countRefused: vi.fn(),
      routingOf: async () => ({ kind: "model", ...ORGANIZATION, priced: false }),
    },
    spend: { countUnusedAnswer, record },
  });
  const clear = () =>
    service.clear({
      ...ORGANIZATION,
      items: ["a", "b"].map((text) => ({ text, isNameExempt: false, recordKey: `record-${text}` })),
      patterns: [],
    });
  return { clear, countUnusedAnswer };
}

describe("PiiReadAroundRedactionService", () => {
  /** @scenario "A batch's records are billed at the same time" */
  it("starts every record's charge at once and waits for them all", async () => {
    const stored: (() => void)[] = [];
    const record = vi.fn(
      () =>
        new Promise<{ billed: boolean; mayLand: boolean }>((resolve) => {
          stored.push(() => resolve({ billed: true, mayLand: false }));
        }),
    );
    const { clear } = redactionOver({
      record,
      findPersonalData: async () => ({
        source: "model",
        sentCharacters: 2,
        callDurationsMs: [100],
        billed: [["a"], ["b"]],
        unanswered: [],
        findings: [[], []],
      }),
    });
    let isDone = false;
    const cleared = (async () => {
      await clear();
      isDone = true;
    })();

    await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(2));
    stored[0]?.();
    await Promise.resolve();
    expect(isDone).toBe(false);
    stored[1]?.();
    await cleared;
    expect(isDone).toBe(true);
  });

  /** @scenario "A model call answered after its text failed still counts towards the cap" */
  it("counts a call that is answered after its batch failed", async () => {
    let answerLate: ((durationMs: number) => void) | undefined;
    const { clear, countUnusedAnswer } = redactionOver({
      findPersonalData: async ({ onLateAnswer }) => {
        answerLate = onLateAnswer;
        return {
          source: "failed",
          sentCharacters: 2,
          callDurationsMs: [],
          billed: [[], []],
          unanswered: ["a", "b"],
          findings: [[], []],
        };
      },
    });
    await clear();
    expect(countUnusedAnswer).not.toHaveBeenCalled();

    answerLate?.(250);
    expect(countUnusedAnswer).toHaveBeenCalledExactlyOnceWith({
      ...ORGANIZATION,
      texts: [],
      callDurationsMs: [250],
      priced: false,
    });
  });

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
