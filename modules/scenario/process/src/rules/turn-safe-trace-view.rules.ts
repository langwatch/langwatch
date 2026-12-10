/**
 * System instructions and tool calls ride inside the captured conversation in formats too many to
 * parse safely, so while either is hidden a scenario reader reads the whole conversation as hidden,
 * and the trace read redacts input, output and their params keys with its usual placeholder.
 */

import type { CategoryVisibility, Protections } from "@langwatch/trace-contract";

/** The view as given, with input and output hidden while system or tools are (fail-closed). */
export function turnSafeTraceProtections(view: Protections): Protections {
  const categories = view.contentCategories;
  if (categories === undefined) return hideConversation(view);
  const hiddenTurns = [categories.system, categories.tools].find((category) => !category.canSee);
  if (hiddenTurns === undefined) return view;
  const { restrictVisibleTo } = hiddenTurns;
  const hide = (category: CategoryVisibility): CategoryVisibility =>
    category.canSee ? { canSee: false, restrictVisibleTo } : category;
  return {
    ...hideConversation(view),
    contentCategories: {
      ...categories,
      input: hide(categories.input),
      output: hide(categories.output),
    },
  };
}

function hideConversation(view: Protections): Protections {
  return { ...view, canSeeCapturedInput: false, canSeeCapturedOutput: false };
}
