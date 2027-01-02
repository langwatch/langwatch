/**
 * One judge call's hold over the memory store, at a given room, for the call-hold suites; and a
 * store whose checked reserves wait once they have reached it.
 */

import { createTestLogger } from "@langwatch/test-harness";

import type {
  InstantEvalJudgeHoldRepository,
  InstantEvalJudgePosted,
} from "../../repositories/instant-eval-judge-hold.repository.ts";
import { MemoryInstantEvalJudgeHoldRepository } from "../../repositories/memory/memory.instant-eval-judge-hold.repository.ts";
import { InstantEvalJudgeCallHoldService } from "../../services/instant-eval-judge-call-hold.service.ts";

export const ORGANIZATION_ID = "organization-1";
const ONE_DOLLAR = 1_000_000_000n;
/** No markup, so a cost of ours is held at itself and the numbers read plainly. */
const PRICING = { usdPerMillionInputTokens: 1, markup: 1 };

export function callHold({
  holds,
  roomNanoUsd,
  posted,
  logger = createTestLogger().logger,
}: {
  holds: InstantEvalJudgeHoldRepository;
  roomNanoUsd: bigint;
  /** The posted total read at admission; absent counts no row landing later. */
  posted?: InstantEvalJudgePosted;
  logger?: ReturnType<typeof createTestLogger>["logger"];
}) {
  return InstantEvalJudgeCallHoldService.create({
    holds,
    organizationId: ORGANIZATION_ID,
    spentNanoUsd: ONE_DOLLAR - roomNanoUsd,
    monthlyMaximumNanoUsd: undefined,
    posted,
    pricing: PRICING,
    logger,
  });
}

/** The memory store, whose checked reserves wait until `answer` once they have reached it. */
export function storeAnsweringLate() {
  const memory = MemoryInstantEvalJudgeHoldRepository.create();
  let answer: () => void = () => undefined;
  let reached: () => void = () => undefined;
  const late = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const isReached = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const holds: InstantEvalJudgeHoldRepository = {
    reserve: async (input) => {
      if (input.postedSince !== undefined) {
        reached();
        await late;
      }
      return memory.reserve(input);
    },
    release: (input) => memory.release(input),
    getPosted: (input) => memory.getPosted(input),
    post: (input) => memory.post(input),
  };
  return { memory, holds, answer: () => answer(), isReached };
}
