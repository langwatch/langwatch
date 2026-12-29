import { createAttributeNameMatcher } from "@langwatch/data-privacy-contract";
import { canReadEvaluationContent, type Protections } from "@langwatch/trace-contract";

/** The redactions a trace read made for an evaluation honours. */
export type ReadProtections = Pick<
  Protections,
  | "canSeeCosts"
  | "canSeeCapturedInput"
  | "canSeeCapturedOutput"
  | "contentCategories"
  | "hiddenAttributes"
>;

/** A background run reads the whole trace: no member asked for it, so nothing is redacted. */
export const INTERNAL_PROTECTIONS: ReadProtections = {
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  contentCategories: {
    input: { canSee: true, restrictVisibleTo: null },
    output: { canSee: true, restrictVisibleTo: null },
    system: { canSee: true, restrictVisibleTo: null },
    tools: { canSee: true, restrictVisibleTo: null },
  },
};

/** Whether a trace read with these protections can differ from what was captured. */
export function mayHideContent(protections: ReadProtections): boolean {
  if (!canReadEvaluationContent(protections)) return true;
  const { contentCategories, hiddenAttributes = [] } = protections;
  if (hiddenAttributes.length > 0) return true;

  return (
    contentCategories !== undefined &&
    Object.values(contentCategories).some((category) => !category.canSee)
  );
}

/** Whether a rule on a custom attribute hides which conversation a result is of. */
export function isConversationHidden({
  hiddenAttributes = [],
}: Pick<Protections, "hiddenAttributes">): boolean {
  const isHidden = createAttributeNameMatcher(hiddenAttributes.map(({ pattern }) => pattern));
  return isHidden("gen_ai.conversation.id");
}

/**
 * The same reader with all captured content shown; costs and the plan's window stay theirs. Only
 * to tell whether a run would read hidden content: what it reads is never answered or evaluated.
 */
export const withContentShown = (protections: ReadProtections): ReadProtections => ({
  ...protections,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  contentCategories: INTERNAL_PROTECTIONS.contentCategories,
  hiddenAttributes: [],
});

/** Why a run is skipped when it would read content hidden from the member who asked for it. */
export const HIDDEN_CONTENT_SKIP_DETAILS =
  "The person who ran this evaluation cannot see all the trace content it reads, so it was skipped";

/**
 * Whether the earlier evaluations' text may be read. The shared check reads an absent tools entry
 * as visible; here it stays hidden, so a caller that drops the categories cannot widen access.
 */
export const canReadEarlierEvaluationContent = (protections: ReadProtections): boolean =>
  canReadEvaluationContent(protections) && protections.contentCategories?.tools?.canSee === true;
