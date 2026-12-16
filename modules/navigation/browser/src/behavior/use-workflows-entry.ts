import { navigationApi } from "./navigation-api.ts";

/**
 * Whether the Build section lists Workflows: only for a project holding a workflow of its own,
 * not just the graphs behind agents and evaluators. Hidden while the answer loads, so the entry
 * never shows and then leaves; a failed read keeps it, as the menu always had it.
 */
export function useWorkflowsEntry({ projectId }: { projectId: string | undefined }): boolean {
  const standalone = navigationApi.workflow.hasStandalone.useQuery(
    { projectId: projectId ?? "" },
    { enabled: !!projectId, staleTime: 60_000 },
  );
  if (!projectId) return true;
  if (standalone.isError) return true;
  return standalone.data === true;
}
