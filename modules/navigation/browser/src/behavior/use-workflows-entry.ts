import { navigationApi } from "./navigation-api.ts";

/**
 * Whether the Build section lists Workflows: only for a project with a workflow of its own, not
 * just the graphs behind agents and evaluators. Hidden while loading, so it never shows and then
 * leaves, and for a project withheld from the reader. A failed read keeps it.
 */
export function useWorkflowsEntry({
  projectId,
  isWithheld,
}: {
  projectId: string | undefined;
  isWithheld: boolean;
}): boolean {
  const standalone = navigationApi.workflow.hasStandalone.useQuery(
    { projectId: projectId ?? "" },
    { enabled: !!projectId && !isWithheld, staleTime: 60_000 },
  );
  if (isWithheld) return false;
  if (!projectId) return true;
  if (standalone.isError) return true;
  return standalone.data === true;
}
