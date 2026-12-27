/**
 * An organization kept on the hosted classifier, or off every hosted model, at each door of the
 * judge: the metered call, the unmetered classify, a completion and a scenario judgement.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-hosted-switches.feature
 * @vitest-environment node
 */
import {
  INSTANT_EVAL_HOSTED_DISABLED_MESSAGE,
  INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG,
  INSTANT_EVALS_HOSTED_DISABLED_FLAG,
  instantEvalCostUsd,
  type InstantEvalJudgeRouteTable,
  NANO_USD_PER_USD,
  SEARCH_ROUTE,
} from "@langwatch/instant-eval-judge-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it, vi } from "vitest";

import { MemoryInstantEvalClassifierChannel } from "../../__tests__/support/instant-eval-classifier.test-fakes.ts";
import { ScriptedInstantEvalDecisionModelChannel } from "../../__tests__/support/instant-eval-decision-model.test-fakes.ts";
import {
  completion,
  completionRouteTable,
  POLITE,
  REASONING,
} from "../../__tests__/support/instant-eval-judge-completion.test-fakes.ts";
import {
  syntheticRouteTable,
  yesNo,
} from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import {
  ScriptedInstantEvalHostedDecisionsChannel,
  ScriptedInstantEvalLlmJudgeChannel,
} from "../../__tests__/support/instant-eval-judge-router.test-fakes.ts";
import {
  scenarioJudgeCall,
  SYNTHETIC_SCENARIO_PRICING,
} from "../../__tests__/support/instant-eval-scenario-judge.test-fakes.ts";
import { MemoryInstantEvalHostedSwitchesChannel } from "../../channels/memory/memory.instant-eval-hosted-switches.channel.ts";
import { MemoryInstantEvalJudgeChannels } from "../../channels/memory/memory.instant-eval-judge.channels.ts";
import {
  MemoryInstantEvalJudgeProjectRepository,
  MemoryInstantEvalJudgeRepositories,
} from "../../repositories/memory/memory.instant-eval-judge.repositories.ts";
import { InstantEvalJudgeModule } from "../instant-eval-judge.app.ts";

const PROJECT_ID = "project-1";
const ORGANIZATION_ID = "organization-1";
const CLASSIFIER_ONLY = INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG;
const HOSTED_DISABLED = INSTANT_EVALS_HOSTED_DISABLED_FLAG;

const CALL = {
  projectId: PROJECT_ID,
  text: "Input: hi",
  questions: [yesNo("q1", "The output answers the input")],
};

type SwitchStates = Partial<
  Record<typeof CLASSIFIER_ONLY | typeof HOSTED_DISABLED, "on" | "off" | "unreadable">
>;

/** The hosted classifier is decision-b here; a routed llm_judge call asks decision-a instead. */
async function boot({
  switches = {},
  table = completionRouteTable(),
}: { switches?: SwitchStates; table?: InstantEvalJudgeRouteTable } = {}) {
  const answered = ({ questions }: { questions: readonly { id: string }[] }) => ({
    verdicts: questions.map(({ id }) => ({ questionId: id, probability: 0.995 })),
    inputTokens: 1_000,
    isTextTruncated: false,
  });
  const flags = MemoryInstantEvalHostedSwitchesChannel.create();
  for (const [flag, state] of Object.entries(switches)) {
    flags.set({ flag: flag as keyof SwitchStates, organizationId: ORGANIZATION_ID, state });
  }
  const reads = vi.spyOn(flags, "resolveEnabledState");
  const classifier = MemoryInstantEvalClassifierChannel.create({
    answer: async (input) => answered(input),
  });
  const classified = vi.spyOn(classifier, "classify");
  const hostedDecisions = ScriptedInstantEvalHostedDecisionsChannel.create({ answer: answered });
  const llmJudge = ScriptedInstantEvalLlmJudgeChannel.create({
    answer: () => ({ outcome: "answered", verdict: true, inputTokens: 1, outputTokens: 1 }),
  });
  const app = await InstantEvalJudgeModule.create({
    dependencies: {},
    repositories: {
      ...MemoryInstantEvalJudgeRepositories.create(),
      projects: MemoryInstantEvalJudgeProjectRepository.create({
        rows: new Map([[PROJECT_ID, { organizationId: ORGANIZATION_ID }]]),
      }),
    },
    channels: {
      ...MemoryInstantEvalJudgeChannels.create(),
      classifier,
      decisionModels: ScriptedInstantEvalDecisionModelChannel.create({
        answer: () => answered(CALL),
      }),
      hostedDecisions,
      llmJudge,
      flags,
      logger: createTestLogger().logger,
    },
    config: {
      classifierBaseUrl: undefined,
      classifierModel: undefined,
      globalTokensPerSecond: 300_000,
      tenantTokensPerSecond: 150_000,
      judgeRoutes: table,
      judgeRoutePricing: SYNTHETIC_SCENARIO_PRICING,
      openAiBaseUrl: undefined,
      gatewayBaseUrl: undefined,
      isSaas: true,
      nodeEnvironment: "production",
    },
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: undefined as never,
  });
  const charged = vi.fn(async () => undefined);
  app.connectSpendCommands({ recordSpendPriced: { send: charged } } as never);
  return {
    app,
    charged,
    reads,
    classified,
    routedSends: () =>
      hostedDecisions.requests.length + llmJudge.requests.length + llmJudge.calls.length,
  };
}

type Booted = Awaited<ReturnType<typeof boot>>;

const expectNothingSent = ({ charged, classified, routedSends }: Booted) => {
  expect(classified).not.toHaveBeenCalled();
  expect(routedSends()).toBe(0);
  expect(charged).not.toHaveBeenCalled();
};

const politeCompletion = { name: "polite", schema: POLITE };
const writtenCompletion = { name: "verdict", schema: REASONING };

describe("given an organization kept on the hosted classifier", () => {
  const switches = { [CLASSIFIER_ONLY]: "on" } as const;

  /** @scenario "A routed judge call is answered by the hosted classifier" */
  it("answers a routed judge call on the classifier at its flat price", async () => {
    const kept = await boot({ switches });
    const unrouted = await boot();

    const answer = await kept.app.judge({ ...CALL, route: { job: "llm_judge" } });
    const flat = await unrouted.app.judge(CALL);

    expect(answer).toMatchObject({ outcome: "judged", isRouteDropped: true });
    expect(kept.classified).toHaveBeenCalledTimes(1);
    expect(kept.routedSends()).toBe(0);
    expect(answer.outcome === "judged" && answer.priceUsd).toBeGreaterThan(0);
    expect(answer.outcome === "judged" && answer.priceUsd).toBe(
      flat.outcome === "judged" && flat.priceUsd,
    );
  });

  it("answers a yes or no completion on LangWatch Evals from the classifier", async () => {
    const kept = await boot({ switches });

    const answer = await kept.app.complete(completion({ job: "evals", schema: politeCompletion }));

    expect(answer).toMatchObject({ outcome: "completed", route: "decision" });
    expect(kept.classified).toHaveBeenCalledTimes(1);
    expect(kept.routedSends()).toBe(0);
  });

  /** @scenario "A routed run or judged query is answered by the hosted classifier" */
  it("answers a routed classify on the classifier", async () => {
    const kept = await boot({ switches });

    const judgement = await kept.app.classify({ ...CALL, route: { job: "llm_judge" } });

    expect(judgement.verdicts).toHaveLength(1);
    expect(judgement.routing).toBeUndefined();
    expect(judgement.isRouteDropped).toBe(true);
    expect(kept.classified).toHaveBeenCalledTimes(1);
    expect(kept.routedSends()).toBe(0);
  });

  /** @scenario "A run that loses its route keeps its cost ceiling" */
  it("holds the classifier's send on the ceiling a routed classify came with", async () => {
    const kept = await boot({ switches });
    const hold = vi.fn(async (_nanoUsd: number) => true);
    const settle = vi.fn();
    const costCeiling = { hold, settle };

    await kept.app.classify({ ...CALL, route: SEARCH_ROUTE, costCeiling });

    const heldNanoUsd = hold.mock.calls[0]?.[0] ?? 0;
    expect(hold).toHaveBeenCalledTimes(1);
    expect(heldNanoUsd).toBeGreaterThan(0);
    // 1,000 input tokens at the published rate, before the markup.
    const costNanoUsd = Math.ceil(instantEvalCostUsd({ inputTokens: 1_000 }) * NANO_USD_PER_USD);
    expect(settle).toHaveBeenCalledExactlyOnceWith({ heldNanoUsd, costNanoUsd });
  });

  /** @scenario "A run that loses its route keeps its cost ceiling" */
  it("sends nothing where the ceiling has no room for the classifier", async () => {
    const kept = await boot({ switches });
    const costCeiling = { hold: async () => false, settle: vi.fn() };

    const judgement = await kept.app.classify({ ...CALL, route: SEARCH_ROUTE, costCeiling });

    expect(judgement.skippedReason).toBe("query_cost_ceiling");
    expectNothingSent(kept);
  });

  it("holds nothing where the caller sent no route and holds the send itself", async () => {
    const kept = await boot({ switches });
    const hold = vi.fn(async () => true);

    const judgement = await kept.app.classify({
      ...CALL,
      costCeiling: { hold, settle: vi.fn() },
    });

    expect(judgement).not.toHaveProperty("isRouteDropped");
    expect(hold).not.toHaveBeenCalled();
    expect(kept.classified).toHaveBeenCalledTimes(1);
  });

  /** @scenario "What only an LLM answers is refused" */
  it.each([
    {
      name: "LangWatch Judge on a yes or no schema",
      ask: ({ app }: Booted) =>
        app.complete(completion({ job: "judge", schema: politeCompletion })),
    },
    {
      name: "a schema an LLM must write",
      ask: ({ app }: Booted) =>
        app.complete(completion({ job: "evals", schema: writtenCompletion })),
    },
    {
      name: "a scenario verdict",
      ask: ({ app }: Booted) => app.judgeScenario(scenarioJudgeCall()),
    },
    {
      name: "a scenario turn decision",
      ask: ({ app }: Booted) => app.judgeScenario(scenarioJudgeCall({ phase: "decision" })),
    },
  ])("refuses $name", async ({ ask }) => {
    const kept = await boot({ switches });

    expect(await ask(kept)).toMatchObject({
      outcome: "refused",
      code: "instant_eval_hosted_classifier_only",
    });
    expectNothingSent(kept);
  });

  /** @scenario "Without a hosted classifier in the route table every call is refused" */
  it("refuses every call where the route table names no hosted classifier", async () => {
    const table = syntheticRouteTable({
      backends: { "decision-b": { kind: "decisions", model: "decision-model-b" } },
    });
    const kept = await boot({ switches, table });

    expect(await kept.app.judge(CALL)).toMatchObject({
      outcome: "refused",
      code: "instant_eval_hosted_classifier_only",
    });
    expect(await kept.app.classify({ ...CALL, route: SEARCH_ROUTE })).toMatchObject({
      verdicts: [],
      skippedReason: "classifier_not_configured",
    });
    expectNothingSent(kept);
  });
});

describe("given a license key that names its organization and no project", () => {
  const call = { ...CALL, projectId: "vk-managed", organizationId: ORGANIZATION_ID };

  /** @scenario "A call through a license key that names no project is still judged" */
  it("classifies on the key's own rate share", async () => {
    const { app, classified } = await boot();

    expect((await app.classify(call)).verdicts).toHaveLength(1);
    expect(classified.mock.calls[0]?.[0]).toMatchObject({ projectId: "vk-managed" });
  });

  /** @scenario "A call through a license key that names no project obeys the switches" */
  it("reads the organization's switches", async () => {
    const off = await boot({ switches: { [HOSTED_DISABLED]: "on" } });
    const kept = await boot({ switches: { [CLASSIFIER_ONLY]: "on" } });

    expect(await off.app.classify(call)).toMatchObject({
      verdicts: [],
      skippedReason: "classifier_not_configured",
    });
    expectNothingSent(off);
    await kept.app.classify({ ...call, route: { job: "llm_judge" } });
    expect(kept.classified).toHaveBeenCalledTimes(1);
    expect(kept.routedSends()).toBe(0);
  });
});

describe("given an organization with LangWatch's hosted models switched off", () => {
  const switches = { [HOSTED_DISABLED]: "on" } as const;

  /** @scenario "Every hosted judge call is refused by name" */
  it.each([
    { name: "a judge call", ask: ({ app }: Booted) => app.judge(CALL) },
    {
      name: "a routed judge call",
      ask: ({ app }: Booted) => app.judge({ ...CALL, route: { job: "llm_judge" } }),
    },
    {
      name: "a paid model call",
      ask: ({ app }: Booted) => app.judge({ ...CALL, billedAs: "model_call" }),
    },
    {
      name: "a completion",
      ask: ({ app }: Booted) =>
        app.complete(completion({ job: "evals", schema: writtenCompletion })),
    },
    {
      name: "a scenario judgement",
      ask: ({ app }: Booted) => app.judgeScenario(scenarioJudgeCall()),
    },
  ])("refuses $name", async ({ ask }) => {
    const off = await boot({ switches });

    expect(await ask(off)).toEqual({
      outcome: "refused",
      code: "instant_eval_hosted_disabled",
      message: INSTANT_EVAL_HOSTED_DISABLED_MESSAGE,
    });
    expectNothingSent(off);
  });

  it("skips a run's classify as not configured", async () => {
    const off = await boot({ switches });

    expect((await off.app.classify(CALL)).skippedReason).toBe("classifier_not_configured");
    expectNothingSent(off);
  });

  /** @scenario "Off wins over classifier only" */
  it("refuses as switched off when both switches are on", async () => {
    const off = await boot({ switches: { ...switches, [CLASSIFIER_ONLY]: "on" } });

    expect(await off.app.judge(CALL)).toMatchObject({ code: "instant_eval_hosted_disabled" });
  });

  /** @scenario "An own decision model still answers" */
  it("answers on the organization's own decision model and reads no switch", async () => {
    const off = await boot({ switches });
    const decisionModel = {
      model: "acme/decisions",
      wire: "jev",
      providerModel: "decisions",
      endpoint: "https://api.example.com/v1/decisions",
      authHeader: "bearer",
      apiKey: "customer-key",
    } as const;

    expect(await off.app.judge({ ...CALL, decisionModel })).toMatchObject({ outcome: "judged" });
    expect((await off.app.classify({ ...CALL, decisionModel })).verdicts).toHaveLength(1);
    expect(off.reads).not.toHaveBeenCalled();
  });
});

describe("given an organization whose switches cannot be read", () => {
  /** @scenario "A judge call is refused while a switch cannot be read" */
  it.each([CLASSIFIER_ONLY, HOSTED_DISABLED])(
    "judges nothing while %s is unreadable",
    async (flag) => {
      const unread = await boot({ switches: { [flag]: "unreadable" } });

      expect(await unread.app.judge(CALL)).toMatchObject({
        outcome: "refused",
        code: "instant_eval_hosted_unreadable",
      });
      expect((await unread.app.classify(CALL)).skippedReason).toBe(
        "classifier_provider_unavailable",
      );
      expectNothingSent(unread);
    },
  );

  /** @scenario "A judge call is refused while a switch cannot be read" */
  it.each([
    {
      name: "a completion",
      ask: ({ app }: Booted) =>
        app.complete(completion({ job: "evals", schema: politeCompletion })),
    },
    {
      name: "a scenario verdict",
      ask: ({ app }: Booted) => app.judgeScenario(scenarioJudgeCall()),
    },
    {
      name: "a scenario turn decision",
      ask: ({ app }: Booted) => app.judgeScenario(scenarioJudgeCall({ phase: "decision" })),
    },
  ])("refuses $name while a switch is unreadable", async ({ ask }) => {
    const unread = await boot({ switches: { [HOSTED_DISABLED]: "unreadable" } });

    expect(await ask(unread)).toMatchObject({
      outcome: "refused",
      code: "instant_eval_hosted_unreadable",
    });
    expectNothingSent(unread);
  });

  it("judges nothing when the read throws", async () => {
    const unread = await boot();
    unread.reads.mockRejectedValue(new Error("the store is down"));

    expect(await unread.app.judge(CALL)).toMatchObject({ code: "instant_eval_hosted_unreadable" });
    expectNothingSent(unread);
  });
});
