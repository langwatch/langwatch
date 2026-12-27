/**
 * The judge app over memory stores with an organization's hosted model switches set, for a suite
 * that reads what each door sends and charges.
 */
import {
  INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG,
  INSTANT_EVALS_HOSTED_DISABLED_FLAG,
  type InstantEvalJudgeRouteTable,
} from "@langwatch/instant-eval-judge-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { expect, vi } from "vitest";

import { InstantEvalJudgeModule } from "../../app/instant-eval-judge.app.ts";
import { MemoryInstantEvalHostedSwitchesChannel } from "../../channels/memory/memory.instant-eval-hosted-switches.channel.ts";
import { MemoryInstantEvalJudgeChannels } from "../../channels/memory/memory.instant-eval-judge.channels.ts";
import {
  MemoryInstantEvalJudgeProjectRepository,
  MemoryInstantEvalJudgeRepositories,
} from "../../repositories/memory/memory.instant-eval-judge.repositories.ts";
import { MemoryInstantEvalClassifierChannel } from "./instant-eval-classifier.test-fakes.ts";
import { ScriptedInstantEvalDecisionModelChannel } from "./instant-eval-decision-model.test-fakes.ts";
import { completionRouteTable } from "./instant-eval-judge-completion.test-fakes.ts";
import { yesNo } from "./instant-eval-judge-route.test-fakes.ts";
import {
  ScriptedInstantEvalHostedDecisionsChannel,
  ScriptedInstantEvalLlmJudgeChannel,
} from "./instant-eval-judge-router.test-fakes.ts";
import { SYNTHETIC_SCENARIO_PRICING } from "./instant-eval-scenario-judge.test-fakes.ts";

const PROJECT_ID = "project-1";
export const ORGANIZATION_ID = "organization-1";
export const CLASSIFIER_ONLY = INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG;
export const HOSTED_DISABLED = INSTANT_EVALS_HOSTED_DISABLED_FLAG;

export const CALL = {
  projectId: PROJECT_ID,
  text: "Input: hi",
  questions: [yesNo("q1", "The output answers the input")],
};

type SwitchStates = Partial<
  Record<typeof CLASSIFIER_ONLY | typeof HOSTED_DISABLED, "on" | "off" | "unreadable">
>;

/** The hosted classifier is decision-b here; a routed llm_judge call asks decision-a instead. */
export async function bootHostedSwitches({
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

export type HostedSwitchesBooted = Awaited<ReturnType<typeof bootHostedSwitches>>;

export const expectNothingSent = ({ charged, classified, routedSends }: HostedSwitchesBooted) => {
  expect(classified).not.toHaveBeenCalled();
  expect(routedSends()).toBe(0);
  expect(charged).not.toHaveBeenCalled();
};
