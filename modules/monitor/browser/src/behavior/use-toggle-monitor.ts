/** Pause or resume one online evaluation, then write the confirmed status into its reads. */

import { monitorApi } from "./monitor-api.ts";

/** A resume clears the automatic pause on the server, so the cache drops it too. */
function switchedStatusOf(enabled: boolean | undefined) {
  if (enabled === undefined) return {};
  return enabled
    ? { enabled, autoPausedAt: null, autoPausedReason: null, autoPausedCause: null }
    : { enabled };
}

export function useToggleMonitor({
  projectId,
  onError,
}: {
  projectId: string | undefined;
  onError: (error: unknown) => void;
}) {
  const utils = monitorApi.useUtils();
  const mutation = monitorApi.monitors.toggle.useMutation({
    onSuccess: (_result, { projectId: project, id, enabled, confirmsPiiPrice }) => {
      const confirmed = switchedStatusOf(enabled);
      utils.monitors.getAllForProject.setData({ projectId: project }, (monitors) =>
        monitors?.map((monitor) => (monitor.id === id ? { ...monitor, ...confirmed } : monitor)),
      );
      utils.monitors.getById.setData({ projectId: project, id }, (monitor) =>
        monitor ? { ...monitor, ...confirmed } : monitor,
      );
      if (confirmsPiiPrice) {
        void utils.monitors.getAllForProject.invalidate({ projectId: project });
        void utils.monitors.getById.invalidate({ projectId: project, id });
      }
      // Whether it can be backfilled depends on its status.
      void utils.evaluations.getOnlineEvaluationBackfill.invalidate({
        projectId: project,
        monitorId: id,
      });
    },
    onError,
  });
  return {
    setEnabled: (change: { id: string; enabled: boolean; confirmsPiiPrice?: true }) => {
      if (projectId) mutation.mutate({ ...change, projectId });
    },
    /** Keeps the yes to the price alone: one paused since the list was read stays paused. */
    confirmPiiPrice: (id: string) => {
      if (projectId) mutation.mutate({ id, projectId, confirmsPiiPrice: true });
    },
  };
}
