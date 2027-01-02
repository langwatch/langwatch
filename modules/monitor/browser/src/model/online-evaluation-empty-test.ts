/**
 * Why Test it lists nothing while the project holds traces: the picked range is too short, or the
 * query reads only the live application's. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */

/** What an empty list is widened by. */
export type EmptyTestWidening = "range" | "traffic" | "both";

/** The reason and the click that fills the list, by what is widened. */
export function emptyTestWordsOf({
  widening,
  noun,
  isCustomRange,
}: {
  widening: EmptyTestWidening;
  /** Two picked dates, which the last 90 days may hold traces after as well as before. */
  isCustomRange: boolean;
  /** "traces" or "conversations". */
  noun: string;
}): Readonly<{ words: string; action: string }> {
  const others = isCustomRange ? `Other ${noun} of the last 90 days` : `Older ${noun}`;
  if (widening === "range") {
    return { words: `${others} do.`, action: "Show the last 90 days" };
  }
  if (widening === "traffic") {
    return {
      words: `It reads only ${noun} from your live application.`,
      action: "Remove the live application filter",
    };
  }
  return {
    words: `${others} do, from outside your live application.`,
    action: "Remove that filter and show the last 90 days",
  };
}
