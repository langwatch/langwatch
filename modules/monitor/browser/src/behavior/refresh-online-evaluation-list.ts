/** Reads the list again after a save, so it opens with the evaluation already in it. */

type ListCache = Readonly<{
  invalidate: (input: { projectId: string }, filters: { refetchType: "all" }) => Promise<void>;
}>;

/**
 * The list is not on screen while an evaluation is saved, and a cached list shows its old rows
 * until it is read again: this reads it now, on screen or not. A failed read never fails the save.
 */
export async function refreshOnlineEvaluationList({
  list,
  projectId,
}: {
  list: ListCache;
  projectId: string;
}): Promise<void> {
  await list.invalidate({ projectId }, { refetchType: "all" });
}
