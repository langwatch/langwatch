/**
 * Whether the project can call the LLM judge's model: the provider in front of its id is enabled.
 * Read only for an LLM judge. While the providers load, or if they cannot be read, the model is
 * taken as callable, so a slow read never hides a price that is real.
 */
import { monitorApi } from "./monitor-api.ts";

export function useModelCallable({
  projectId,
  model,
  enabled,
}: {
  projectId: string;
  model: string;
  enabled: boolean;
}): boolean {
  const providers = monitorApi.modelProvider.listAllForProjectForFrontend.useQuery(
    { projectId },
    { enabled },
  );
  if (!enabled || providers.isError || !providers.data) return true;
  const provider = model.split("/")[0] ?? "";
  return providers.data.some((row) => row.provider === provider && row.enabled);
}
