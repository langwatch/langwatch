/** Reads the list again after a save, so it opens with the evaluation already in it. */

type ListCache = Readonly<{
  invalidate: (input: { projectId: string }, filters: { refetchType: "all" }) => Promise<void>;
}>;

/** The longest a finished save waits for the list: a read that went offline pauses without end. */
const LONGEST_WAIT_MS = 5_000;

/**
 * The list is not on screen while an evaluation is saved, and a cached list shows its old rows
 * until it is read again: this reads it now, on screen or not. The save is done by then, so a
 * failed or stuck read is left for the list to report.
 */
export async function refreshOnlineEvaluationList({
  list,
  projectId,
}: {
  list: ListCache;
  projectId: string;
}): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    list.invalidate({ projectId }, { refetchType: "all" }).catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, LONGEST_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
}
