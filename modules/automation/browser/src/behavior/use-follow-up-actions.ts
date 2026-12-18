/**
 * The reads and the save behind the follow-up actions block: the evaluation's stored actions, the
 * destinations a picker offers, and saveFollowUpActions writing the whole set after the evaluation.
 */
import type { FollowUpActionDraft } from "@langwatch/automation-contract";

import { api } from "./automation-api.ts";
import { useProjectDatasets, useSlackConnections } from "./use-automation-reads.ts";

/** The evaluation's live follow-up actions; none for an evaluation not saved yet. */
export function useFollowUpActions({
  projectId,
  monitorId,
}: {
  projectId: string;
  monitorId: string | undefined;
}) {
  return api.automation.findFollowUpActions.useQuery(
    { projectId, monitorId: monitorId ?? "" },
    { enabled: !!projectId && !!monitorId },
  );
}

/** How many live follow-up actions an evaluation has, for its delete prompt. */
export function useFollowUpActionCount({
  projectId,
  monitorId,
}: {
  projectId: string;
  monitorId: string;
}): number | undefined {
  const count = api.automation.countFollowUpActions.useQuery(
    { projectId, monitorId },
    { enabled: !!projectId && !!monitorId },
  );
  return count.data?.count;
}

/** The Slack connections and datasets the block's pickers offer. */
export function useFollowUpDestinations({ projectId }: { projectId: string }) {
  const slack = useSlackConnections({ projectId });
  const datasets = useProjectDatasets({ projectId });
  return {
    slackConnections: (slack.data?.connections ?? []).map(({ id, name, kind }) => ({
      id,
      name,
      kind,
    })),
    datasets: (datasets.data ?? []).map(({ id, name }) => ({ id, name })),
  };
}

/** Writes the set and puts the answer in the cache the block reads. */
export function useSaveFollowUpActions({ projectId }: { projectId: string }) {
  const utils = api.useUtils();
  const save = api.automation.saveFollowUpActions.useMutation();
  return async ({
    monitorId,
    actions,
  }: {
    monitorId: string;
    actions: FollowUpActionDraft[];
  }): Promise<void> => {
    const saved = await save.mutateAsync({ projectId, monitorId, actions });
    utils.automation.findFollowUpActions.setData({ projectId, monitorId }, saved);
    utils.automation.countFollowUpActions.setData(
      { projectId, monitorId },
      { count: saved.length },
    );
    void utils.automation.getTriggers.invalidate({ projectId });
  };
}
