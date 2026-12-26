import type {
  TriggerMatchPlan,
  TriggerMatchPreview,
  TriggerMatchPreviewGap,
} from "@langwatch/automation-contract";

import { useAutomationHost } from "../model/automation-host.ts";
import { matchedTracesFilter, type MatchedTrace } from "../model/trigger-match-preview.ts";
import { api } from "./automation-api.ts";
import { useMatchingTraces } from "./use-automation-reads.ts";

/** A result can land after its trace started, so the list looks a day further back. */
const LIST_LEAD_MS = 24 * 60 * 60 * 1000;
const LIST_SORT = { columnId: "time", direction: "desc" as const };
const LIST_PAGE_SIZE = 5;
const FAILED_TITLE = "Couldn't look for matching traces.";

export type TriggerMatchPreviewState =
  | Readonly<{ kind: "idle" | "loading" | "no_permission" | "empty" }>
  | Readonly<{ kind: "unavailable"; reason: TriggerMatchPreviewGap }>
  | Readonly<{ kind: "failed"; words: string; retry: () => void }>
  | Readonly<{
      kind: "ready";
      traces: readonly MatchedTrace[];
      hasMore: boolean;
      /** Matched traces the traces list does not show this reader. */
      notShown: number;
      /** The project's content setting hides input and output from every message. */
      isTextHiddenInMessages: boolean;
    }>;

/**
 * The traces a confirmed statement matched lately: the server answers their ids, and the traces
 * list, with this reader's permissions, answers what they say.
 */
export function useTriggerMatchPreview({
  projectId,
  statement,
  plan,
  isConfirmed,
}: {
  projectId: string;
  statement: string;
  plan: TriggerMatchPlan | undefined;
  isConfirmed: boolean;
}): TriggerMatchPreviewState {
  const host = useAutomationHost();
  const canSeeTraces = host.hasPermission("traces:view");
  const isAsked = isConfirmed && plan !== undefined && projectId !== "";
  const isValue = plan?.shape === "value";
  const isRun = isAsked && !isValue && canSeeTraces;
  const matches = api.automation.previewQueryMatches.useQuery(
    { projectId, query: statement.trim() },
    { enabled: isRun, retry: false, refetchOnWindowFocus: false },
  );
  const answer = isRun ? matches.data : undefined;
  const found = answer?.status === "ready" ? answer : undefined;
  const filter = matchedTracesFilter(found?.traceIds ?? []);
  const listed = useMatchingTraces({
    input: {
      projectId,
      timeRange: { from: (found?.window.from ?? 0) - LIST_LEAD_MS, to: found?.window.to ?? 0 },
      sort: LIST_SORT,
      page: 1,
      pageSize: LIST_PAGE_SIZE,
      query: filter,
    },
    enabled: found !== undefined && filter !== "",
  });

  if (!isAsked) return { kind: "idle" };
  if (isValue) return { kind: "unavailable", reason: "value" };
  if (!canSeeTraces) return { kind: "no_permission" };
  const failed = [matches, listed].find((read) => read.error);
  if (failed) {
    const why = host.describeFailure({ error: failed.error, fallbackTitle: FAILED_TITLE });
    return {
      kind: "failed",
      words: why === FAILED_TITLE ? why : `${FAILED_TITLE} ${why}`,
      retry: () => void failed.refetch(),
    };
  }
  return stateOfAnswer({ answer, traces: filter === "" ? [] : listed.data?.items });
}

/** The state of an answered run; loading until both the ids and their traces are there. */
function stateOfAnswer({
  answer,
  traces,
}: {
  answer: TriggerMatchPreview | undefined;
  traces: readonly MatchedTrace[] | undefined;
}): TriggerMatchPreviewState {
  if (!answer) return { kind: "loading" };
  if (answer.status === "unavailable") return { kind: "unavailable", reason: answer.reason };
  if (answer.traceIds.length === 0) return { kind: "empty" };
  if (!traces) return { kind: "loading" };
  // The list sorts by the traces' own time; the matches keep the order they matched in.
  const order = new Map(answer.traceIds.map((id, index) => [id, index]));
  const place = ({ traceId }: MatchedTrace) => order.get(traceId) ?? order.size;
  return {
    kind: "ready",
    traces: traces.toSorted((a, b) => place(a) - place(b)),
    hasMore: answer.hasMore,
    notShown: answer.traceIds.length - traces.length,
    isTextHiddenInMessages: answer.hidesText,
  };
}
