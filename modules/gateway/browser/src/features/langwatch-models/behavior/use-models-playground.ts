import { useUiFlags } from "@langwatch/browser-host/feature-flag";
import { creditsClient } from "@langwatch/enterprise-billing-client";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import type { PlaygroundRunInput } from "@langwatch/gateway-contract";

import { api } from "../../../behavior/gateway-api.ts";
import { useGatewayHost } from "../../../model/gateway-host.ts";
import { useModelsOrganizationId } from "./use-models-organization.ts";

/** Whether a run may be asked: not answered yet, off Cloud, a release flag off, or yes. */
export type PlaygroundAvailability =
  | Readonly<{ state: "loading" }>
  | Readonly<{ state: "not-on-cloud" }>
  | Readonly<{ state: "not-enabled" }>
  | Readonly<{ state: "no-project" }>
  | Readonly<{ state: "available"; projectId: string; mayRun: boolean }>;

/** A run needs the models API and model credits released: never the free allowance (ADR-272). */
export function usePlaygroundAvailability(): PlaygroundAvailability {
  const host = useGatewayHost();
  const flags = useUiFlags();
  const organizationId = useModelsOrganizationId();
  const modelsApi = flags.flag(FrontendFlags.release_langwatch_models_api);
  const credits = flags.flag(FrontendFlags.release_model_credits);
  if (!host.deployment().isSaas) return { state: "not-on-cloud" };
  if (organizationId === void 0 || modelsApi === void 0 || credits === void 0) {
    return { state: "loading" };
  }
  if (!modelsApi || !credits) return { state: "not-enabled" };
  const projectId = host.project()?.id;
  if (!projectId) return { state: "no-project" };
  return { state: "available", projectId, mayRun: host.hasPermission("models:call") };
}

/** The balance, read only on Cloud with credits released, where billing shows it (ADR-272 d7). */
export function usePlaygroundBalance() {
  const host = useGatewayHost();
  const organizationId = useModelsOrganizationId();
  const creditsReleased = useUiFlags().flag(FrontendFlags.release_model_credits) === true;
  const enabled =
    host.deployment().isSaas &&
    creditsReleased &&
    organizationId !== void 0 &&
    host.hasPermission("organization:view");
  const query = creditsClient.credits.summary.useQuery(
    { organizationId: organizationId ?? "" },
    { enabled, retry: false, refetchOnWindowFocus: false },
  );
  return { query, enabled };
}

/** One paid run; the balance is read again once it answers, where it may be read at all. */
export function usePlaygroundRun() {
  const balance = usePlaygroundBalance();
  const run = api.langwatchModelsPlayground.run.useMutation({
    onSettled: () => {
      if (balance.enabled) void balance.query.refetch();
    },
  });
  return {
    run: (input: PlaygroundRunInput) => run.mutate(input),
    result: run.data,
    error: run.error,
    isRunning: run.isPending,
    reset: run.reset,
  };
}
