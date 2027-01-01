/**
 * The drafts open on the online evaluation editor and under Test it on an evaluator's page, one
 * entry each, from the moment the page opens them until it closes. What the server says of a
 * draft is never kept here.
 * @see modules/monitor/specs/online-evaluation-editor-draft.feature
 */
import { defineSlice } from "@langwatch/browser-host/global-store";
import type { EditorDraft, QueryDraft } from "@langwatch/monitor-contract/draft";
import { nowInstant } from "@langwatch/time";
import { useLayoutEffect, useState } from "react";

/** An open draft, and what it opened as: that value tells one opening of an id from the next. */
type Entry<Draft> = Readonly<{ start: Draft; draft: Draft }>;
type Entries<Draft> = Readonly<Record<string, Entry<Draft>>>;

type OpenDrafts = Readonly<{
  /** The editor's drafts. */
  evaluations: Entries<EditorDraft>;
  /** The queries an evaluator is tested on. */
  queries: Entries<QueryDraft>;
}>;

export const useOpenDrafts = defineSlice<OpenDrafts>({
  name: "monitor:online-evaluation-editor",
  create: () => ({ evaluations: {}, queries: {} }),
});

/** One of the slice's two lists, read and written back. */
type Shelf<Draft> = Readonly<{
  read: (all: OpenDrafts) => Entries<Draft>;
  written: (entries: Entries<Draft>) => Partial<OpenDrafts>;
}>;

const EVALUATIONS: Shelf<EditorDraft> = {
  read: (all) => all.evaluations,
  written: (evaluations) => ({ evaluations }),
};

const QUERIES: Shelf<QueryDraft> = {
  read: (all) => all.queries,
  written: (queries) => ({ queries }),
};

/** The draft a page shows, and the one way it changes: a function from the draft as it is now. */
export type HeldDraft<Draft> = Readonly<{
  /** Tells this opening of the page from every other one of the same draft. */
  opening: string;
  draft: Draft;
  edit: (change: (draft: Draft) => Draft) => void;
}>;

/** The query half of a held draft, whichever page holds it. */
export type HeldQuery = Readonly<{
  draft: QueryDraft;
  edit: (change: <Draft extends QueryDraft>(draft: Draft) => Draft) => void;
}>;

function open<Draft>({ shelf, id, start }: { shelf: Shelf<Draft>; id: string; start: Draft }) {
  useOpenDrafts.setState((all) =>
    shelf.written({ ...shelf.read(all), [id]: { start, draft: start } }),
  );
}

/** Closes the entry this start opened; a later opening of the same id is left alone. */
function close<Draft>({ shelf, id, start }: { shelf: Shelf<Draft>; id: string; start: Draft }) {
  useOpenDrafts.setState((all) => {
    const { [id]: entry, ...others } = shelf.read(all);
    return entry?.start === start ? shelf.written(others) : all;
  });
}

function change<Draft>({
  shelf,
  id,
  start,
  to,
}: {
  shelf: Shelf<Draft>;
  id: string;
  start: Draft;
  to: (draft: Draft) => Draft;
}) {
  useOpenDrafts.setState((all) => {
    const entries = shelf.read(all);
    const entry = entries[id];
    if (entry?.start !== start) return all;
    const draft = to(entry.draft);
    return draft === entry.draft ? all : shelf.written({ ...entries, [id]: { start, draft } });
  });
}

function useHeldDraft<Draft>({
  shelf,
  id: currentId,
  opens,
}: {
  shelf: Shelf<Draft>;
  id: string;
  /** What the draft opens as, asked once. */
  opens: () => Draft;
}): HeldDraft<Draft> {
  const [{ id, start, opening }] = useState(() => ({
    id: currentId,
    start: opens(),
    opening: nowInstant().epochMilliseconds.toString(36),
  }));
  const entry = useOpenDrafts((all) => shelf.read(all)[id]);
  // Before every other effect of the page, so the first of them finds the draft open.
  useLayoutEffect(() => {
    open({ shelf, id, start });
    return () => close({ shelf, id, start });
  }, [shelf, id, start]);
  return {
    opening,
    draft: entry?.start === start ? entry.draft : start,
    edit: (to) => change({ shelf, id, start, to }),
  };
}

/** The key of an evaluation's draft: its id, or `new` until it is saved. */
export function evaluationDraftId({
  projectId,
  monitorId,
}: {
  projectId: string;
  monitorId: string | undefined;
}): string {
  return `${projectId}:${monitorId ?? "new"}`;
}

/** The online evaluation editor's draft while it is open. */
export function useEvaluationDraft({
  projectId,
  monitorId,
  opens,
}: {
  projectId: string;
  monitorId: string | undefined;
  opens: () => EditorDraft;
}): HeldDraft<EditorDraft> {
  const id = evaluationDraftId({ projectId, monitorId });
  return useHeldDraft({ shelf: EVALUATIONS, id, opens });
}

/** A query an evaluator is tested on: an online evaluation's that runs it, or the member's own. */
export function useTestedQueryDraft({
  projectId,
  evaluatorId,
  monitorId,
  opens,
}: {
  projectId: string;
  /** Absent for an evaluator not saved yet. */
  evaluatorId: string | undefined;
  /** The online evaluation whose query it is; absent for the member's own. */
  monitorId: string | undefined;
  opens: () => QueryDraft;
}): HeldDraft<QueryDraft> {
  const id = `${projectId}:${evaluatorId ?? "new"}:${monitorId ?? "own"}`;
  return useHeldDraft({ shelf: QUERIES, id, opens });
}

/** An open evaluation's draft changed from anywhere; false when no page holds it. */
export function editOpenEvaluation({
  id,
  to,
}: {
  id: string;
  to: (draft: EditorDraft) => EditorDraft;
}): boolean {
  const entry = useOpenDrafts.getState().evaluations[id];
  if (!entry) return false;
  change({ shelf: EVALUATIONS, id, start: entry.start, to });
  return true;
}
