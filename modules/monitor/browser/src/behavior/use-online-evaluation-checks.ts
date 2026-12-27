/** The Review tab's automatic checks, and the switch for judging results again (ADR-283). */
import { useMonitorHost } from "../model/monitor-host.ts";
import { monitorApi } from "./monitor-api.ts";

export function useOnlineEvaluationChecks({
  projectId,
  monitorId,
}: {
  projectId: string;
  monitorId: string;
}) {
  const host = useMonitorHost();
  const utils = monitorApi.useUtils();
  const evaluation = { projectId, monitorId };
  const checks = monitorApi.evaluationReviews.getChecks.useQuery(evaluation);
  const rejudge = monitorApi.evaluationReviews.setRejudge.useMutation({
    onError: (error: unknown) =>
      host.failed({ error, fallbackTitle: "Couldn't change judging again" }),
    onSuccess: (updated) => utils.evaluationReviews.getChecks.setData(evaluation, updated),
  });
  return {
    checks,
    setRejudge: (isOn: boolean) => rejudge.mutate({ ...evaluation, isOn }),
    isSwitching: rejudge.isPending,
  };
}
