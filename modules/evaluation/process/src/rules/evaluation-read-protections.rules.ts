import { canReadEvaluationContent, type Protections } from "@langwatch/trace-contract";

/** The redactions a trace read made for an evaluation honours. */
export type ReadProtections = Pick<
  Protections,
  "canSeeCosts" | "canSeeCapturedInput" | "canSeeCapturedOutput" | "contentCategories"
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

/**
 * Whether the earlier evaluations' text may be read. The shared check reads an absent tools entry
 * as visible; here it stays hidden, so a caller that drops the categories cannot widen access.
 */
export const canReadEarlierEvaluationContent = (protections: ReadProtections): boolean =>
  canReadEvaluationContent(protections) && protections.contentCategories?.tools?.canSee === true;
