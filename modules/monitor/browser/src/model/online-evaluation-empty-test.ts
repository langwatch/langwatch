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
}: {
  widening: EmptyTestWidening;
  /** "traces" or "conversations". */
  noun: string;
}): Readonly<{ words: string; action: string }> {
  if (widening === "range") {
    return { words: `Older ${noun} do.`, action: "Show the last 90 days" };
  }
  if (widening === "traffic") {
    return {
      words: `It reads only ${noun} from your live application.`,
      action: `Include all ${noun}`,
    };
  }
  return {
    words: `Older ${noun} do, from outside your live application.`,
    action: `Include all ${noun} of the last 90 days`,
  };
}
