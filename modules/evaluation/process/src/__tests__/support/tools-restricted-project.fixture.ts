/**
 * A project that restricts tool calls, as LangWatchQL answers it: the project's own view hides
 * them, a saved query's background run does not, and a statement that reads them is refused.
 */
import {
  type AnalyticsApi,
  LangWatchQLNotPermittedError,
  type LangWatchQLProtections,
} from "@langwatch/analytics-contract";

const BACKGROUND_RUN: LangWatchQLProtections = {
  catalogue: { permissions: [] },
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  contentCategories: { tools: { canSee: true } },
};

export const TOOLS_RESTRICTED_PROJECT: Pick<
  AnalyticsApi,
  "resolveProjectProtections" | "resolveSavedBackgroundQueryProtections"
> = {
  resolveProjectProtections: async () => ({
    ...BACKGROUND_RUN,
    contentCategories: { tools: { canSee: false } },
  }),
  resolveSavedBackgroundQueryProtections: async () => BACKGROUND_RUN,
};

/** Refuses a caller the tools gate holds back, as the policy refuses a statement reading them. */
export function refuseHiddenTools(protections: LangWatchQLProtections): void {
  if (protections.contentCategories?.tools?.canSee !== false) return;
  throw new LangWatchQLNotPermittedError([
    {
      code: "GATED_COLUMN",
      clause: "projection",
      message: "This column is not available to you.",
      hint: "Remove the column.",
      missingGates: ["tools"],
    },
  ]);
}
