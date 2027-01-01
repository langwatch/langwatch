/**
 * A LangWatchQL caller's protections in the Trace peer's own shape, for hydration's trace reads.
 * @see specs/lwql/api.feature
 */

import type { LangWatchQLProtections } from "@langwatch/analytics-contract";
import type { Protections } from "@langwatch/trace-contract";

const visibility = (canSee: boolean) => ({ canSee, restrictVisibleTo: null });

/**
 * Every content category named, because the Trace peer reads each one it is given. System
 * instructions follow captured input, as the LangWatchQL gates do. An unnamed tools category
 * reads as visible, as on span reads, so a producer restricts tools by naming it.
 */
export function traceProtectionsOf({
  protections,
}: {
  protections: LangWatchQLProtections;
}): Protections {
  const canSeeInput = protections.canSeeCapturedInput === true;
  const canSeeOutput = protections.canSeeCapturedOutput === true;
  return {
    canSeeCosts: protections.canSeeCosts,
    canSeeCapturedInput: canSeeInput,
    canSeeCapturedOutput: canSeeOutput,
    contentCategories: {
      input: visibility(canSeeInput),
      output: visibility(canSeeOutput),
      system: visibility(canSeeInput),
      tools: visibility(protections.contentCategories?.tools?.canSee !== false),
    },
    ...(protections.hiddenAttributes?.length
      ? {
          hiddenAttributes: protections.hiddenAttributes.map((pattern) => ({
            pattern,
            visibleTo: "those a data privacy rule names",
          })),
        }
      : {}),
  };
}
