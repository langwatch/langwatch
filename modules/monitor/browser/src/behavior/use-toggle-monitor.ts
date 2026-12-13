/** Pause or resume one online evaluation, then write the confirmed status into its reads. */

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
    onSuccess: (_result, { projectId: project, id, enabled }) => {
      utils.monitors.getAllForProject.setData({ projectId: project }, (monitors) =>
        monitors?.map((monitor) => (monitor.id === id ? { ...monitor, enabled } : monitor)),
      );
      utils.monitors.getById.setData({ projectId: project, id }, (monitor) =>
        monitor ? { ...monitor, enabled } : monitor,
      );
    },
    onError,
  });
  return {
    setEnabled: ({ id, enabled }: { id: string; enabled: boolean }) => {
      if (projectId) mutation.mutate({ id, projectId, enabled });
    },
  };
}
