/**
 * The reads and the save behind the follow-up actions block: the evaluation's stored actions, the
 * destinations a picker offers, and saveFollowUpActions writing the whole set after the evaluation.
 */
import type {
  AutomationFollowUpPrivacy,
  FollowUpActionDraft,
} from "@langwatch/automation-contract";

import { columnsOf } from "../features/authoring/model/dataset-mapping.ts";
import { provesDatasetDeletion } from "../model/dataset-list.ts";
import type { NamedRef } from "../model/delivery-draft.ts";
import type { FollowUpBlockState } from "../model/follow-up-block.ts";
import { api } from "./automation-api.ts";
import { useOrganizationTeamProject } from "./automation-session.ts";
import {
  useAnnotationQueues,
  useOrganizationMembers,
  useProjectDatasets,
  useSlackConnections,
} from "./use-automation-reads.ts";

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

const NOTHING_HIDDEN: AutomationFollowUpPrivacy = {
  hidesVariables: false,
  hidesInput: false,
  hidesOutput: false,
};

/** What the project's privacy rules leave out of a follow-up's dataset rows. */
export function useFollowUpPrivacy({
  projectId,
}: {
  projectId: string;
}): AutomationFollowUpPrivacy {
  const privacy = api.automation.getFollowUpPrivacy.useQuery(
    { projectId },
    { enabled: !!projectId },
  );
  return privacy.data ?? NOTHING_HIDDEN;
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
    datasets: (datasets.data ?? []).map((dataset) => ({
      id: dataset.id,
      name: dataset.name,
      columns: columnsOf(dataset).map((column) => column.name),
    })),
    datasetsLoaded: provesDatasetDeletion(datasets),
  };
}

/**
 * Every person and queue an annotation queue action can name, by the id it stores; undefined until
 * the server answered both this visit, so a cached list never reads someone as gone.
 */
export function useFollowUpParticipants(): readonly NamedRef[] | undefined {
  const { organization, project } = useOrganizationTeamProject();
  const queues = useAnnotationQueues({ projectId: project?.id });
  const people = useOrganizationMembers({ organizationId: organization?.id });
  const isFresh = [queues, people].every(
    (read) => read.isFetchedAfterMount && !read.isFetching && !read.isError,
  );
  if (!isFresh || !queues.data || !people.data) return undefined;
  return [
    ...queues.data.map(({ id, name }) => ({ id: `queue-${id}`, name: name ?? "" })),
    ...people.data.members.map(({ user }) => ({ id: `user-${user.id}`, name: user.name ?? "" })),
  ];
}

/** Writes the set and puts the answer in the cache the block reads. */
export function useSaveFollowUpActions({ projectId }: { projectId: string }) {
  const utils = api.useUtils();
  const save = api.automation.saveFollowUpActions.useMutation();
  return async ({
    monitorId,
    actions,
    seen,
  }: {
    monitorId: string;
    actions: FollowUpActionDraft[];
    /** The stored actions the draft was read from; one saved since in another tab stays. */
    seen?: string[] | undefined;
  }): Promise<void> => {
    const before = utils.automation.findFollowUpActions.getData({ projectId, monitorId }) ?? [];
    const saved = await save.mutateAsync({ projectId, monitorId, actions, seen });
    utils.automation.findFollowUpActions.setData({ projectId, monitorId }, saved);
    for (const trigger of saved) {
      utils.automation.getTriggerById.setData({ projectId, triggerId: trigger.id }, trigger);
    }
    const savedIds = new Set(saved.map((trigger) => trigger.id));
    for (const { id } of before.filter((trigger) => !savedIds.has(trigger.id))) {
      void utils.automation.getTriggerById.invalidate({ projectId, triggerId: id });
    }
    utils.automation.countFollowUpActions.setData(
      { projectId, monitorId },
      { count: saved.length },
    );
    void utils.automation.getTriggers.invalidate({ projectId });
  };
}

/** A new evaluation's ticked actions whose save failed, by the id it saved as, until one saves. */
const heldDrafts = new Map<string, FollowUpBlockState>();

export function holdFollowUpDraft({
  monitorId,
  state,
}: {
  monitorId: string;
  state: FollowUpBlockState;
}): void {
  heldDrafts.set(monitorId, state);
}

export function heldFollowUpDraft(monitorId: string | undefined): FollowUpBlockState | undefined {
  return monitorId ? heldDrafts.get(monitorId) : undefined;
}

export function releaseFollowUpDraft(monitorId: string): void {
  heldDrafts.delete(monitorId);
}
