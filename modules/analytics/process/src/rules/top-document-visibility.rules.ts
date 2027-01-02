/**
 * The documents a project's traces retrieved, as their reader may see them: how often each was
 * used always, its text and its id as far as the content and attribute rules allow.
 * @see modules/analytics/specs/analytics-timeseries.feature
 */
import type {
  AnalyticsTopDocumentsResult,
  LangWatchQLProtections,
} from "@langwatch/analytics-contract";

import { isAttributeHidden } from "./lwql-hidden-attributes.rules.ts";

/** The attribute a step stores its retrieved documents in. */
const DOCUMENTS_ATTRIBUTE = "langwatch.rag.contexts";
const HIDDEN = "[REDACTED]";

export function topDocumentsVisibleTo({
  result,
  protections,
}: {
  result: AnalyticsTopDocumentsResult;
  protections: Pick<
    LangWatchQLProtections,
    "canSeeCapturedInput" | "contentCategories" | "hiddenAttributes"
  >;
}): AnalyticsTopDocumentsResult {
  const { canSeeCapturedInput, contentCategories, hiddenAttributes = [] } = protections;
  // A listed document no longer says whether a tool retrieved it, so each is taken as if one did.
  const hidesDocument =
    contentCategories?.tools?.canSee === false ||
    isAttributeHidden({ key: DOCUMENTS_ATTRIBUTE, hiddenAttributes });
  const hidesText = hidesDocument || canSeeCapturedInput !== true;

  return {
    ...result,
    topDocuments: result.topDocuments.map((document) => ({
      ...document,
      ...(hidesDocument && { documentId: HIDDEN }),
      ...(hidesText && document.content !== undefined && { content: HIDDEN }),
    })),
  };
}
