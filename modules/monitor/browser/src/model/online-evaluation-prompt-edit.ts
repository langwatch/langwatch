/** The variables of a prompt as it is typed in, key press by key press. Pure. */

/** The last text a variable stood whole in, and where: an edit that breaks it can be undone. */
export type VariableStand = Readonly<{ text: string; at: number }>;

/** Where a variable is after an edit; undefined when the edit reaches into it. */
function placeAfter({ text, at }: VariableStand, length: number, after: string) {
  const most = Math.min(text.length, after.length);
  let start = 0;
  while (start < most && text[start] === after[start]) start++;
  if (at + length <= start) return at;
  let end = 0;
  while (end < most - start && text.at(-1 - end) === after.at(-1 - end)) end++;
  return at >= text.length - end ? at + after.length - text.length : undefined;
}

/** Where each variable stands once the text is `after`; one an edit broke keeps its last stand. */
export function standsAfterEdit({
  variables,
  stands,
  after,
}: {
  /** What each variable is shown as. */
  variables: readonly string[];
  stands: readonly VariableStand[];
  after: string;
}): readonly VariableStand[] {
  return stands.map((stand, index) => {
    const at = placeAfter(stand, variables[index]?.length ?? 0, after);
    return at === undefined ? stand : { text: after, at };
  });
}
