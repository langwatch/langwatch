/**
 * What a batch of rows does with a refusal that passes and with a usage the judge lost: asked
 * again on a run's page, recorded on a query, and a hold on the ceiling kept whole.
 * @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */
import {
  INSTANT_EVAL_CLASSIFIER_LIMITS,
  INSTANT_EVAL_PRICING,
  InstantEvalClassifierUnavailableError,
  instantEvalSkipped,
  type InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InstantEvalClassifyRequest } from "../../channels/instant-eval-judging.channel.ts";
import type { InstantEvalRunQuestion } from "../../rules/instant-eval-run-questions.rules.ts";
import type { EvalResultsRecallService } from "../eval-results-recall.service.ts";
import { InstantEvalJudgeRowsService } from "../instant-eval-judge-rows.service.ts";
import { INSTANT_EVAL_REASK_WAITS_MS } from "../instant-eval-reask.service.ts";

const QUESTION: InstantEvalRunQuestion = {
  id: "annoyed",
  function: "eval_boolean",
  kind: "boolean",
  reads: "probability",
  question: { id: "annoyed", kind: "boolean", instructions: "was the customer annoyed?" },
};
const ROWS = [
  { TraceId: "t1", annoyed: "the first" },
  { TraceId: "t2", annoyed: "the second" },
];
const BATCH = { projectId: "project-1", rows: ROWS, questions: [QUESTION], signal: null };
const UNSENT: InstantEvalJudgement = {
  ...instantEvalSkipped("classifier_provider_unavailable"),
  isUnsent: true,
};
const ANSWERED: InstantEvalJudgement = {
  verdicts: [{ questionId: "annoyed", probability: 0.9 }],
  inputTokens: 100,
  isTextTruncated: false,
};

function rowsOf(answer: (request: InstantEvalClassifyRequest) => InstantEvalJudgement) {
  const texts: string[] = [];
  const write = vi.fn<EvalResultsRecallService["write"]>(async () => undefined);
  const service = InstantEvalJudgeRowsService.create({
    judge: {
      limits: INSTANT_EVAL_CLASSIFIER_LIMITS,
      pricing: INSTANT_EVAL_PRICING,
      classify: async (request) => {
        texts.push(request.text);
        return answer(request);
      },
    },
    concurrency: 1,
    results: {
      recall: async ({ units }) => ({ units, recalled: [], pending: [], judgeModel: "judge" }),
      write,
    },
  });
  return { service, texts, write };
}

/** The second text is refused, unsent, the first `times` it is asked. */
function refusingSecond(times: number) {
  let refusals = 0;
  return rowsOf(({ text }) => (text === "the second" && refusals++ < times ? UNSENT : ANSWERED));
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("given a page where one text was refused unsent, for a reason that passes", () => {
  /** @scenario "A page asks again for the rows a passing refusal left unsent" */
  it("asks only for that text again, and records its verdict", async () => {
    const { service, texts } = refusingSecond(2);

    const judging = service.judgeRows({ ...BATCH, isReasked: true });
    await vi.runAllTimersAsync();
    const { rows, usage } = await judging;

    expect(texts).toEqual(["the first", "the second", "the second", "the second"]);
    expect(rows.map((row) => row["annoyed"])).toEqual([0.9, 0.9]);
    expect(usage).toMatchObject({ requests: 2, inputTokens: 200, skipped: {} });
  });

  /** @scenario "A page whose refusal does not pass is judged again rather than recorded skipped" */
  it("throws once the waits are spent, and keeps what was answered for the retry", async () => {
    const { service, texts, write } = refusingSecond(Infinity);

    const judging = service
      .judgeRows({ ...BATCH, isReasked: true, source: { kind: "run", id: "run-1" } })
      .catch((error: unknown) => error);
    await vi.runAllTimersAsync();

    expect(await judging).toBeInstanceOf(InstantEvalClassifierUnavailableError);
    expect(texts).toHaveLength(2 + INSTANT_EVAL_REASK_WAITS_MS.length);
    expect(write).toHaveBeenCalledOnce();
    expect(write.mock.calls[0]?.[0].judged.map(({ unit }) => unit.text)).toEqual(["the first"]);
  });

  /** @scenario "A page stopped while it waits to ask again leaves those rows unjudged" */
  it("stops waiting on a stop, and names the row it left", async () => {
    const stop = new AbortController();
    const { service, texts } = refusingSecond(Infinity);

    const judging = service.judgeRows({ ...BATCH, signal: stop.signal, isReasked: true });
    await vi.advanceTimersByTimeAsync(100);
    stop.abort();
    const { rows, cancellation } = await judging;

    expect(texts).toHaveLength(2);
    expect(rows[0]?.["annoyed"]).toBe(0.9);
    expect(cancellation).toEqual({ unjudgedRows: [1] });
  });

  /** @scenario "A page stopped while it waits to ask again leaves those rows unjudged" */
  it("names the row it left when the stop comes while what was answered is kept", async () => {
    const stop = new AbortController();
    const { service, write } = refusingSecond(Infinity);
    write.mockImplementationOnce(async () => stop.abort());

    const judging = service.judgeRows({
      ...BATCH,
      signal: stop.signal,
      isReasked: true,
      source: { kind: "run", id: "run-1" },
    });
    await vi.runAllTimersAsync();

    expect((await judging).cancellation).toEqual({ unjudgedRows: [1] });
  });

  /** @scenario "A judged query records the skip instead of asking again" */
  it("records the skip on a batch that is not asked again", async () => {
    const { service, texts } = refusingSecond(Infinity);

    const { rows, usage } = await service.judgeRows(BATCH);

    expect(texts).toEqual(["the first", "the second"]);
    expect(rows.map((row) => row["annoyed"])).toEqual([0.9, null]);
    expect(usage.skipped).toEqual({ classifier_provider_unavailable: 1 });
  });
});

describe("given a row whose model refused one of its two questions", () => {
  /** @scenario "A row with one question refused is counted as refused" */
  it("counts the row under the refusal and keeps the other answer", async () => {
    const polite = { ...QUESTION, id: "polite", question: { ...QUESTION.question, id: "polite" } };
    const { service } = rowsOf(() => ({ ...ANSWERED, refusedQuestionIds: ["polite"] }));

    const { rows, usage } = await service.judgeRows({
      ...BATCH,
      rows: [{ TraceId: "t1", annoyed: "the first", polite: "the first" }],
      questions: [QUESTION, polite],
    });

    expect(rows[0]).toMatchObject({ annoyed: 0.9, polite: null });
    expect(usage.skipped).toEqual({ classifier_refused: 1 });
  });
});

describe("given a capped batch with no route, whose classifier answer lost its usage", () => {
  /** @scenario "A classifier send whose usage was lost keeps its hold on the run's ceiling" */
  it.each([
    { name: "is skipped", isThrown: false },
    { name: "throws", isThrown: true },
  ])("settles the hold whole when the call $name", async ({ isThrown }) => {
    const held: number[] = [];
    const settle = vi.fn();
    const { service } = rowsOf(({ text, onUsageUnread }) => {
      if (text === "the first") return ANSWERED;
      onUsageUnread?.();
      if (isThrown) throw new InstantEvalClassifierUnavailableError();
      return instantEvalSkipped("classifier_failed");
    });

    await service.judgeRows({
      ...BATCH,
      costCeiling: { hold: async (nanoUsd) => (held.push(nanoUsd), true), settle },
    });

    const [first, second] = settle.mock.calls.map(([settled]) => settled);
    expect(first.costNanoUsd).toBeGreaterThan(0);
    expect(first.costNanoUsd).toBeLessThan(first.heldNanoUsd);
    expect(second).toEqual({ heldNanoUsd: held[1], costNanoUsd: held[1] });
  });
});
