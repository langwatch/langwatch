/**
 * What the scenario judge may read of its run's trace (ADR-229). System instructions and tool calls
 * ride inside the captured conversation in formats too many to parse safely, so when either is
 * hidden the judge reads the whole conversation as hidden, and the trace read redacts it as usual.
 */

import type { CategoryVisibility, Protections } from "@langwatch/trace-contract";

/** The judge's view: the Admin view, with input and output hidden while system or tools are. */
export function judgeTraceProtections(admin: Protections): Protections {
  const categories = admin.contentCategories;
  if (categories === undefined) return hideConversation(admin);
  const hiddenTurns = [categories.system, categories.tools].find((category) => !category.canSee);
  if (hiddenTurns === undefined) return admin;
  const { restrictVisibleTo } = hiddenTurns;
  const hide = (category: CategoryVisibility): CategoryVisibility =>
    category.canSee ? { canSee: false, restrictVisibleTo } : category;
  return {
    ...hideConversation(admin),
    contentCategories: {
      ...categories,
      input: hide(categories.input),
      output: hide(categories.output),
    },
  };
}

/** Input and output hidden whole, so the read answers its redacted placeholder for both. */
function hideConversation(admin: Protections): Protections {
  return { ...admin, canSeeCapturedInput: false, canSeeCapturedOutput: false };
}
