/**
 * Whether a saved evaluator detected PII before that needed a payer.
 * @see modules/data-privacy/specs/pii-existing-checks-keep-running.feature
 */
import { PII_CHECKS_PAYER_SINCE } from "@langwatch/data-privacy-contract";
import { Temporal, toDate } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createEvaluatorTestApp } from "./evaluator.fixture.ts";

const projectId = "project-1";
const START = Temporal.Instant.from(PII_CHECKS_PAYER_SINCE);
const BEFORE = toDate(START.subtract({ hours: 1 }));
const AFTER = toDate(START.add({ hours: 1 }));

const PII = { evaluatorType: "presidio/pii_detection", settings: {} };
const JUDGE = {
  evaluatorType: "langevals/llm_boolean",
  settings: { model: "openai/gpt-5-mini", prompt: "Is it polite?" },
};
type Config = typeof PII | typeof JUDGE;

/** An evaluator saved with each config at each moment, the first one creating it. */
async function evaluatorSaved([first, ...later]: readonly [
  { at: Date; config: Config },
  ...{ at: Date; config: Config }[],
]) {
  const { app } = createEvaluatorTestApp();
  const evaluatorId = "evaluator_1";
  vi.setSystemTime(first.at);
  await app.create({
    id: evaluatorId,
    projectId,
    name: "Personal data",
    slug: "personal-data",
    type: "evaluator",
    config: first.config,
    caller: { type: "system" },
  });
  for (const { at, config } of later) {
    vi.setSystemTime(at);
    await app.update({ id: evaluatorId, projectId, data: { config }, caller: { type: "system" } });
  }
  return { app, isOlder: () => app.detectedPiiBeforePayer({ evaluatorId, projectId }) };
}

describe("given a saved evaluator that is asked whether it detected PII before the price", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());

  /** @scenario "An evaluator that detected PII before the price stays an older one" */
  it.each([
    { next: "nothing", later: [] },
    { next: "another PII version", later: [{ at: AFTER, config: PII }] },
    { next: "an LLM judge", later: [{ at: AFTER, config: JUDGE }] },
  ])("says yes for one from before, with $next saved after", async ({ later }) => {
    const { isOlder } = await evaluatorSaved([{ at: BEFORE, config: PII }, ...later]);

    await expect(isOlder()).resolves.toBe(true);
  });

  /** @scenario "An evaluator that detects PII only since the price is new" */
  it("says no for one made after it", async () => {
    const { isOlder } = await evaluatorSaved([{ at: AFTER, config: PII }]);

    await expect(isOlder()).resolves.toBe(false);
  });

  /** @scenario "An evaluator that detects PII only since the price is new" */
  it("says no for an LLM judge from before that detects PII since", async () => {
    const { isOlder } = await evaluatorSaved([
      { at: BEFORE, config: JUDGE },
      { at: AFTER, config: PII },
    ]);

    await expect(isOlder()).resolves.toBe(false);
  });

  /** @scenario "An evaluator that detects PII only since the price is new" */
  it("says no for a copy made after it", async () => {
    const { app } = await evaluatorSaved([{ at: BEFORE, config: PII }]);
    vi.setSystemTime(AFTER);
    await app.copy({
      evaluatorId: "evaluator_1",
      projectId: "project-2",
      sourceProjectId: projectId,
      newEvaluatorId: "evaluator_2",
      actorId: "user_ada",
    });

    const copy = { evaluatorId: "evaluator_2", projectId: "project-2" };
    await expect(app.detectedPiiBeforePayer(copy)).resolves.toBe(false);
  });

  it("says no for one that does not exist", async () => {
    const { app } = createEvaluatorTestApp();

    const missing = { evaluatorId: "evaluator_9", projectId };
    await expect(app.detectedPiiBeforePayer(missing)).resolves.toBe(false);
  });
});
