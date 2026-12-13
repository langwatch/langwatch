/** Pause or resume one online evaluation, then refresh every read that shows its status. */

import { monitorApi } from "./monitor-api.ts";

export function useToggleMonitor({
  projectId,
  onError,
}: {
  projectId: string | undefined;
  onError: (error: unknown) => void;
}) {
  const utils = monitorApi.useUtils();
  const mutation = monitorApi.monitors.toggle.useMutation({
    onSuccess: (_result, input) => {
      void utils.monitors.getAllForProject.invalidate({ projectId: input.projectId });
      void utils.monitors.getById.invalidate({ projectId: input.projectId, id: input.id });
      void utils.evaluations.listOnlineEvaluationSummaries.invalidate();
    },
    onError,
  });
  return {
    setEnabled: ({ id, enabled }: { id: string; enabled: boolean }) => {
      if (projectId) mutation.mutate({ id, projectId, enabled });
    },
  };
}
