import type { TriggerAction } from "@langwatch/automation-contract";
import {
  PRIVACY_SETTING_MARKER,
  REDACTED_MARKER,
  type TraceOutgoingMarker,
} from "@langwatch/trace-contract";

/** What one automation's messages show for hidden text: people read all but a webhook's. */
export function hiddenTextMarkerFor({ action }: { action: TriggerAction }): TraceOutgoingMarker {
  return action === "SEND_WEBHOOK" ? REDACTED_MARKER : PRIVACY_SETTING_MARKER;
}
