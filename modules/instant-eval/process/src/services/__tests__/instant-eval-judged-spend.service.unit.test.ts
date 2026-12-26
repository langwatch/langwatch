/**
 * A run's and a judged query's spend, recorded through the Instant Evals judge under the
 * organization this module resolves (ADR-174 decision 13). The judge stands in as a fixture
 * that answers only `recordSpend`, so any other call on it fails the test.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 * @see modules/instant-eval/specs/instant-eval-billing.feature
 */
import type { LangWatchQLJudgementCall } from "@langwatch/analytics-contract";
import {
  INSTANT_EVAL_PRICING,
  type InstantEvalJudgeApi,
  type InstantEvalJudgeSpendRecord,
} from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { InstantEvalJudgeChannel } from "../../channels/instant-eval-judging.channel.ts";
import { DeterministicInstantEvalJudgeChannel } from "../../channels/memory/memory.instant-eval-judging.channel.ts";
import type { InstantEvalOutcomeCommands } from "../../eventing/instant-eval-processing.intent.ts";
import { InstantEvalFinishService } from "../instant-eval-finish.service.ts";
import { InstantEvalJudgeRowsService } from "../instant-eval-judge-rows.service.ts";
import { InstantEvalJudgedSpendService } from "../instant-eval-judged-spend.service.ts";
import { InstantEvalQueryJudgingService } from "../instant-eval-query-judging.service.ts";

const logger = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@langwatch/observability", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLogger: () => logger,
}));

const PROJECT_ID = "project-unknown-to-the-judge";
const ORGANIZATION_ID = "organization-resolved-here";
const RUN_ID = "run-1";
const AT = Temporal.Instant.from("2026-10-07T10:00:00Z");

const JUDGEMENT = {
  column: "polite",
  function: "eval_bool",
  reads: "probability",
  kind: "boolean",
  instructions: "Is it polite?",
} as LangWatchQLJudgementCall;

type BesideBilled = Parameters<InstantEvalOutcomeCommands["recordSpendBesideBilled"]>[0];

/** The judge as a fixture answering only `recordSpend`, and what it was told. */
function judging({
  fails = false,
  failsFirst = 0,
  addFails = false,
}: { fails?: boolean; failsFirst?: number; addFails?: boolean } = {}) {
  const tried: string[] = [];
  const added: BesideBilled[] = [];
  const recorded: InstantEvalJudgeSpendRecord[] = [];
  const lookedUp: string[] = [];
  const judges = createApiFixture<InstantEvalJudgeApi>({
    recordSpend: async (record) => {
      tried.push(record.requestId);
      if (fails || tried.length <= failsFirst)
        throw new Error("the judge could not store the priced fact");
      recorded.push(record);
    },
  });
  const spend = InstantEvalJudgedSpendService.create({
    peers: {
      findOrganizationId: async ({ projectId }) => {
        lookedUp.push(projectId);
        return ORGANIZATION_ID;
      },
      judges,
      runs: {
        recordSpendBesideBilled: async (billed) => {
          added.push(billed);
          if (addFails) throw new Error("the queue is unreachable");
        },
      },
      pricing: INSTANT_EVAL_PRICING,
      wait: async () => undefined,
    },
  });
  return { spend, recorded, lookedUp, tried, added };
}

function finishOver(spend: InstantEvalJudgedSpendService): InstantEvalFinishService {
  return InstantEvalFinishService.create({
    spend,
    budget: { release: async () => undefined, forgetSpent: async () => undefined },
    pricing: INSTANT_EVAL_PRICING,
    now: () => AT,
  });
}

const finishRun = (spend: InstantEvalJudgedSpendService, outcome: "finished" | "cancelled") =>
  finishOver(spend).finish({
    runId: RUN_ID,
    projectId: PROJECT_ID,
    outcome,
    inputTokens: 2_000,
    requests: 40,
  });

async function judgeQuery(
  spend: InstantEvalJudgedSpendService,
  judge: InstantEvalJudgeChannel = DeterministicInstantEvalJudgeChannel.create(),
): Promise<void> {
  const queries = InstantEvalQueryJudgingService.create({
    rows: InstantEvalJudgeRowsService.create({
      judge,
    }),
    budget: {
      reserve: async () => undefined,
      release: async () => undefined,
      forgetSpent: async () => undefined,
    },
    gatewayBudget: { assertWithinGatewayBudget: async () => undefined },
    spend,
    holdPricing: async () => INSTANT_EVAL_PRICING,
    queryTokenBudget: 4_000_000,
    searchRouting: {
      isQueryRouted: async () => false,
      getQueryBounds: async () => ({ outcome: "unbounded" }),
    },
    ownModels: { isOwnDecisionModel: async () => false },
    now: () => AT,
  });
  await queries.judgeQuery({
    projectId: PROJECT_ID,
    judgements: [JUDGEMENT],
    rows: [{ polite: "thank you" }, { polite: "go away" }],
  });
}

describe("given a project the Instant Evals judge has not learned, in an organization Instant Evals resolves", () => {
  /** @scenario "Runs and judged queries record spend under the organization Instant Evals resolves" */
  it.each([
    { work: "run", record: (spend: InstantEvalJudgedSpendService) => finishRun(spend, "finished") },
    { work: "judged query", record: (spend: InstantEvalJudgedSpendService) => judgeQuery(spend) },
  ])(
    "records a $work's spend under that organization, asking the judge for nothing else",
    async ({ record }) => {
      const { spend, recorded, lookedUp } = judging();

      await record(spend);

      expect(lookedUp).toEqual([PROJECT_ID]);
      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        occurredAt: AT.epochMilliseconds,
      });
      expect(recorded[0]?.inputTokens).toBeGreaterThan(0);
    },
  );
});

describe("given a run that judged two thousand input tokens over forty rows", () => {
  describe("when it finishes", () => {
    /** @scenario "A finished run is one confirmed spend record addressed by the run" */
    it("sends one record through the judge, under the run's own id, with its tokens and requests", async () => {
      const { spend, recorded } = judging();

      await finishRun(spend, "finished");

      expect(recorded).toEqual([
        {
          organizationId: ORGANIZATION_ID,
          projectId: PROJECT_ID,
          requestId: `instanteval_${RUN_ID}`,
          inputTokens: 2_000,
          requests: 40,
          runId: RUN_ID,
          // The run's hold, which the judge's spend row releases once it counts the run.
          holdId: RUN_ID,
          occurredAt: AT.epochMilliseconds,
        },
      ]);
    });
  });

  describe("when its finish is retried under another finish reason, on another pod", () => {
    /** @scenario "A retried run records its spend under the same request" */
    /** @scenario "A retried finish records the same request rather than a second one" */
    it("records again under the same request id as the first attempt", async () => {
      const firstPod = judging();
      const secondPod = judging();

      await finishRun(firstPod.spend, "finished");
      await finishRun(secondPod.spend, "cancelled");

      expect(firstPod.recorded[0]?.requestId).toBe(`instanteval_${RUN_ID}`);
      expect(secondPod.recorded[0]?.requestId).toBe(firstPod.recorded[0]?.requestId);
    });
  });

  describe("when the judge cannot store its spend", () => {
    /** @scenario "A record that cannot be dispatched is raised, not dropped" */
    it("raises the failure, so the finish is delivered again", async () => {
      const { spend } = judging({ fails: true });

      await expect(finishRun(spend, "finished")).rejects.toThrow(/could not store/);
    });
  });
});

describe("given a project with no organization", () => {
  it("records nothing and asks the judge for nothing, since there is no one to bill", async () => {
    const recorded: InstantEvalJudgeSpendRecord[] = [];
    const spend = InstantEvalJudgedSpendService.create({
      peers: {
        findOrganizationId: async () => undefined,
        judges: createApiFixture<InstantEvalJudgeApi>({
          recordSpend: async (record) => {
            recorded.push(record);
          },
        }),
        runs: createApiFixture<InstantEvalOutcomeCommands>({}),
        pricing: INSTANT_EVAL_PRICING,
      },
    });

    await finishRun(spend, "finished");

    expect(recorded).toEqual([]);
  });
});

describe("given a routed page billed after its run finished", () => {
  /** @scenario "A routed page that reports after its run finished is billed on its own" */
  it("records it beside the run's record, under the run and an id of its own", async () => {
    const { spend, recorded } = judging();

    await finishRun(spend, "cancelled");
    await finishOver(spend).billLatePage({
      runId: RUN_ID,
      projectId: PROJECT_ID,
      page: 3,
      inputTokens: 0,
      requests: 4,
      costNanoUsd: 5000,
      routedInputTokens: 0,
    });

    expect(recorded.map((record) => record.requestId)).toEqual([
      `instanteval_${RUN_ID}`,
      `instanteval_${RUN_ID}_late_page_3`,
    ]);
    expect(recorded[1]).toMatchObject({ runId: RUN_ID, inputTokens: 0, costNanoUsd: 5000 });
  });
});

describe("given a run and a judged query whose judgements reported output tokens", () => {
  /** @scenario "A run's or a query's spend record keeps the output tokens its judgements reported" */
  it("records a finished run's output tokens beside its input tokens, at the same price", async () => {
    const withTokens = judging();
    const without = judging();

    const priced = await finishOver(withTokens.spend).finish({
      runId: RUN_ID,
      projectId: PROJECT_ID,
      outcome: "finished",
      inputTokens: 2_000,
      outputTokens: 300,
      requests: 40,
    });
    const unpriced = await finishRun(without.spend, "finished");

    expect(withTokens.recorded).toEqual([{ ...without.recorded[0], outputTokens: 300 }]);
    expect(priced).toEqual(unpriced);
  });

  /** @scenario "A run's or a query's spend record keeps the output tokens its judgements reported" */
  it("records a late page's output tokens on its own record", async () => {
    const { spend, recorded } = judging();

    await finishOver(spend).billLatePage({
      runId: RUN_ID,
      projectId: PROJECT_ID,
      page: 3,
      inputTokens: 0,
      outputTokens: 12,
      requests: 4,
      costNanoUsd: 5000,
      routedInputTokens: 0,
    });

    expect(recorded[0]).toMatchObject({ outputTokens: 12, costNanoUsd: 5000 });
  });

  /** @scenario "A run's or a query's spend record keeps the output tokens its judgements reported" */
  it("records a judged query's summed output tokens, one per judged text", async () => {
    const deterministic = DeterministicInstantEvalJudgeChannel.create();
    const judge: InstantEvalJudgeChannel = {
      limits: deterministic.limits,
      pricing: deterministic.pricing,
      classify: async (request) => ({
        ...(await deterministic.classify(request)),
        outputTokens: 5,
      }),
    };
    const { spend, recorded } = judging();

    await judgeQuery(spend, judge);

    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.outputTokens).toBe(10);
  });

  /** @scenario "A run's or a query's spend record keeps the output tokens its judgements reported" */
  it("names no output tokens on a run whose judgements reported none", async () => {
    const { spend, recorded } = judging();

    await finishRun(spend, "finished");

    expect(recorded[0]).not.toHaveProperty("outputTokens");
  });
});

describe("given a charge beside a run", () => {
  const spent = { inputTokens: 40, outputTokens: 2, costNanoUsd: 1_000_000 };
  const beside = { projectId: PROJECT_ID, runId: RUN_ID, spent };

  beforeEach(() => logger.error.mockClear());

  /** @scenario "What is billed beside a run is added to the run's price" */
  it("adds what its spend row bills to the run, under the same id", async () => {
    const { spend, recorded, added } = judging();

    await spend.recordBeside(beside);

    expect(recorded).toHaveLength(1);
    expect(added).toEqual([
      expect.objectContaining({ tenantId: PROJECT_ID, runId: RUN_ID, costUsd: 0.001 }),
    ]);
    expect(added[0]?.priceUsd).toBeCloseTo(0.0013, 12);
    expect(recorded[0]?.requestId).toBe(`instanteval_${RUN_ID}_beside_${added[0]?.besideId}`);
  });

  /** @scenario "What is billed beside a run is added to the run's price" */
  it("adds a judged query's charge to no run", async () => {
    const { spend, recorded, added } = judging();

    await spend.recordBeside({ projectId: PROJECT_ID, spent });

    expect(recorded).toHaveLength(1);
    expect(added).toEqual([]);
  });

  /** @scenario "A charge beside a run is tried again before it is given up as lost" */
  it("tries again under one request id, and bills it once", async () => {
    const { spend, recorded, tried, added } = judging({ failsFirst: 2 });

    await spend.recordBeside(beside);

    expect(tried).toHaveLength(3);
    expect(new Set(tried).size).toBe(1);
    expect(recorded).toHaveLength(1);
    expect(added).toHaveLength(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  /** @scenario "A charge beside a run is tried again before it is given up as lost" */
  it("adds nothing to the run when its spend row never lands, and does not throw", async () => {
    const { spend, tried, added } = judging({ fails: true });

    await expect(spend.recordBeside(beside)).resolves.toBeUndefined();

    expect(tried).toHaveLength(3);
    expect(added).toEqual([]);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ projectId: PROJECT_ID, runId: RUN_ID, ...spent }),
      "Instant Eval spend beside its run or query could not be recorded",
    );
    const [lost] = logger.error.mock.calls[0] ?? [];
    expect(tried[0]).toBe(`instanteval_${RUN_ID}_beside_${lost?.besideId}`);
  });

  /** @scenario "A charge beside a run is tried again before it is given up as lost" */
  it("tries the run's price again under the same id, and does not throw when it never lands", async () => {
    const { spend, recorded, added } = judging({ addFails: true });

    await expect(spend.recordBeside(beside)).resolves.toBeUndefined();

    expect(recorded).toHaveLength(1);
    expect(added).toHaveLength(3);
    expect(new Set(added.map(({ besideId }) => besideId)).size).toBe(1);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ runId: RUN_ID, besideId: added[0]?.besideId, ...spent }),
      "Instant Eval spend beside its run was billed but not added to the run's price",
    );
  });
});
