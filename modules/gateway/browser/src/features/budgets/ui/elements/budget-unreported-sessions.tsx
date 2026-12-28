import { Alert } from "@langwatch/design-system/primitives";
import type { GatewayBudgetDetailResponse } from "@langwatch/gateway-contract";
import { readableDate } from "@langwatch/time";

import { Link } from "../../../../ui/elements/gateway-link.tsx";

const REPORT_USAGE_DOCS_HREF =
  "https://langwatch.ai/docs/ai-gateway/budgets#voice-sessions-with-no-usage-report";

type UnreportedSessions = NonNullable<GatewayBudgetDetailResponse["unreportedVoiceSessions"]>;

/** The voice sessions a budget's spend leaves out, because their usage was never reported. */
export function BudgetUnreportedSessions({
  sessions,
  isBlocking,
}: {
  sessions: UnreportedSessions;
  isBlocking: boolean;
}) {
  const subject =
    sessions.count === 1
      ? "1 voice session has"
      : `${sessions.count.toLocaleString()} voice sessions have`;

  return (
    <Alert.Root status="warning" data-testid="budget-unreported-sessions">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{subject} no usage reported. Cost: Not known</Alert.Title>
        <Alert.Description>
          Counted since {readableDate(sessions.since).toLocaleDateString()}, and not part of the
          spend above.
          {isBlocking && " This budget cannot stop a session whose usage is not reported."}{" "}
          <Link href={REPORT_USAGE_DOCS_HREF} isExternal>
            How to report usage
          </Link>
        </Alert.Description>
      </Alert.Content>
    </Alert.Root>
  );
}
