import { useUiDeployment } from "@langwatch/browser-host/capabilities";
import { azureSafetyKeysOf } from "@langwatch/model-provider-contract";

import {
  type MissingKeyCheck,
  type MissingKeyWords,
  missingKeyWordsOf,
  serviceNeededWhenOff,
} from "../model/missing-key-words.ts";
import { monitorApi } from "./monitor-api.ts";

/**
 * What each check that is off says about the key it needs, by monitor id. The project's keys are
 * read only when some check needs them, and one whose keys are set or still unread says nothing.
 */
export function useMissingKeyWords({
  projectId,
  monitors = [],
}: {
  projectId: string | undefined;
  monitors: readonly (MissingKeyCheck & { id: string })[] | undefined;
}): ReadonlyMap<string, MissingKeyWords> {
  const { isSaaS } = useUiDeployment();
  const needing = monitors.flatMap((monitor) => {
    const service = serviceNeededWhenOff(monitor);
    return service ? [{ monitor, service }] : [];
  });
  const { data: providers } = monitorApi.modelProvider.getAllForProjectForFrontend.useQuery(
    { projectId: projectId ?? "" },
    { enabled: !!projectId && needing.some(({ service }) => service === "azure_safety") },
  );
  const lacksAzureKey = !!providers && azureSafetyKeysOf(providers).kind === "unconfigured";
  return new Map(
    needing
      .filter(({ service }) => service !== "azure_safety" || lacksAzureKey)
      .map(({ monitor: { id, executionMode }, service }) => [
        id,
        missingKeyWordsOf({ service, executionMode, isSaaS }),
      ]),
  );
}
