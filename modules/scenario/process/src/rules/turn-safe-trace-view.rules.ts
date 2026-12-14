/**
 * System and tool turns are too varied to parse, so while either is hidden the reader treats
 * the whole conversation as hidden. A dropped category hides it from every reader, admins too.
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
    capturedInputVisibleTo: view.canSeeCapturedInput
      ? restrictVisibleTo
      : view.capturedInputVisibleTo,
    capturedOutputVisibleTo: view.canSeeCapturedOutput
      ? restrictVisibleTo
      : view.capturedOutputVisibleTo,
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
