/**
 * Whether any trace Test it lists holds an image, which a judge that reads text never sees. The
 * trace list keeps each trace's media on these two attributes.
 */
import type { OnlineEvaluationTestWindow } from "@langwatch/evaluation-contract";

import { quoteLiteral } from "../model/online-evaluation-query-words.ts";
import { useOnlineEvaluationPreview } from "./use-online-evaluation-preview.ts";

const IMAGE_CONDITION = ["input", "output"]
  .map((side) => `Attributes['langwatch.reserved.media_refs.${side}'] LIKE '%"image"%'`)
  .join(" OR ");

export function useListedImages({
  projectId,
  traceIds,
  window,
  readsText,
}: {
  projectId: string;
  traceIds: readonly string[];
  window?: OnlineEvaluationTestWindow | undefined;
  /** Whether the judge reads the variables as text, as a prompt does. */
  readsText: boolean;
}): boolean {
  const ids = traceIds.map(quoteLiteral).join(", ");
  const images = useOnlineEvaluationPreview({
    projectId,
    statement: `SELECT TraceId, TraceId AS id FROM traces WHERE TraceId IN (${ids}) AND (${IMAGE_CONDITION})`,
    ...(window ? { window } : {}),
    limit: 1,
    parses: readsText && traceIds.length > 0,
  });
  // A read turned off keeps the answer it had for the judge before.
  return readsText && (images.data?.traces.length ?? 0) > 0;
}
