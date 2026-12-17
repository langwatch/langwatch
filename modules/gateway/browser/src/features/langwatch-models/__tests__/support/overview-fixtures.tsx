/** The Models overview as the tests open it: one read each of month spend and free allowance. */
import { fakeGatewayHost } from "../../../../testing.tsx";
import LangWatchModelsOverviewScreen from "../../ui/sections/langwatch-models-overview.screen.tsx";
import { type ProcedureAnswer, renderModelsScreen } from "./models-test-providers.tsx";

export const READ = {
  coverage: "organization",
  totalUsd: "12.5",
  totalCalls: 10,
  byDay: [],
  byModel: [],
  byProject: [],
};

export function answers({
  allowance = { budgetUsd: 1, remainingUsd: 0.62 },
}: { allowance?: { budgetUsd: number; remainingUsd: number } | null } = {}): ProcedureAnswer {
  return ({ path }) => {
    if (path === "instantEval.freeAllowance") return { allowance };
    if (path === "gatewayUsage.langwatchModels") return READ;
    throw new Error(`unexpected ${path}`);
  };
}

export const CLOUD = {
  isSaas: true,
  appBaseUrl: "https://app.example",
  gatewayBaseUrl: "https://gateway.example/v1",
};

export function open({
  answer = answers(),
  flags = { release_langwatch_models_api: true },
  organization,
  deployment = CLOUD,
}: {
  answer?: ProcedureAnswer;
  flags?: Record<string, boolean | undefined>;
  organization?: null;
  deployment?: { isSaas: boolean; appBaseUrl: string; gatewayBaseUrl?: string };
} = {}) {
  return renderModelsScreen({
    screen: <LangWatchModelsOverviewScreen />,
    answer,
    flags,
    host: fakeGatewayHost({
      permissions: ["gatewayUsage:view"],
      deployment,
      ...(organization === void 0 ? {} : { organization }),
    }),
  });
}
