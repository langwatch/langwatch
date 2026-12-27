import {
  JUDGE_EXAMPLE_NOTE_MAX,
  JUDGE_EXAMPLE_TEXT_MAX,
  type JudgeExample,
} from "@langwatch/evaluator-contract";

const CUT_MARK = " [...] ";

/** A text cut in its middle, so what opens and what closes it are both kept. */
function cutKeepingEnds({ text, max }: { text: string; max: number }): string {
  if (text.length <= max) return text;
  if (max <= CUT_MARK.length) return text.slice(0, max);
  const room = max - CUT_MARK.length;
  const head = Math.ceil(room / 2);
  return `${text.slice(0, head)}${CUT_MARK}${text.slice(text.length - (room - head))}`;
}

/**
 * The example as a judge keeps it: its variables share the text one example keeps, the shortest
 * first, so a long input never pushes out a short output; blank ones are left out.
 */
export function keptExampleOf(example: JudgeExample): JudgeExample {
  const filled = Object.entries(example.variables).filter(([, text]) => text.trim() !== "");
  const bySize = filled.toSorted(([, a], [, b]) => a.length - b.length);
  const kept = new Map<string, string>();
  let left = JUDGE_EXAMPLE_TEXT_MAX;
  for (const [position, [name, text]] of bySize.entries()) {
    const cut = cutKeepingEnds({ text, max: Math.floor(left / (bySize.length - position)) });
    kept.set(name, cut);
    left -= cut.length;
  }
  return {
    ...example,
    variables: Object.fromEntries(filled.map(([name]) => [name, kept.get(name) ?? ""])),
    note: cutKeepingEnds({ text: example.note.trim(), max: JUDGE_EXAMPLE_NOTE_MAX }),
  };
}
