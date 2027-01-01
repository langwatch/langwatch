/** Monitor's word on the price and the monthly maximum of guardrails that detect PII. */
import { useLent } from "@langwatch/browser-host/lent";
import { PiiGuardrailsNoticeToken } from "@langwatch/monitor-client";
import { Suspense } from "react";

export function PiiGuardrailsNotice({
  projectId,
  rows,
}: {
  projectId: string;
  rows: readonly { detectsPii?: boolean }[];
}) {
  const Notice = useLent(PiiGuardrailsNoticeToken);
  if (!Notice || !rows.some(({ detectsPii }) => detectsPii)) return null;
  return (
    <Suspense fallback={null}>
      <Notice projectId={projectId} />
    </Suspense>
  );
}
