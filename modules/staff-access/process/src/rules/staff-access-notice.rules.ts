/** What a waiting request tells its owner, and where they open it. */
import type { RequestWebPushDeliveryCommand } from "@langwatch/notification-contract";
import type { Instant } from "@langwatch/time";

/** The approval page of one request, on this installation's origin. */
export function approvalPathOf({ requestId }: { requestId: string }): string {
  return `/ops/agents/approve/${encodeURIComponent(requestId)}`;
}

/** Shown when the agent's own name cannot be read. */
const UNNAMED_AGENT = "Your agent";

/**
 * The push for one waiting request, gone once the request lapses. A lock screen shows it, so it
 * carries the name its owner gave the agent and nothing the agent wrote: no organization and no
 * reason.
 */
export function requestPushOf({
  ownerUserId,
  requestId,
  agentName,
  expiresAt,
}: {
  ownerUserId: string;
  requestId: string;
  agentName: string | null;
  expiresAt: Instant;
}): RequestWebPushDeliveryCommand {
  const tag = `staff-access:${requestId}`;
  const name = agentName?.trim().replace(/\s+/g, " ") || UNNAMED_AGENT;
  return {
    userId: ownerUserId,
    // The request may reach any customer or none; its push belongs to no customer's project.
    projectId: null,
    idempotencyKey: `staff-access-requested:${requestId}`,
    topic: tag,
    urgency: "high",
    expiresAtMs: expiresAt.epochMilliseconds,
    message: {
      title: `${name} asks for access`,
      body: "Open the request to read it, then approve or deny it.",
      url: approvalPathOf({ requestId }),
      tag,
    },
  };
}
