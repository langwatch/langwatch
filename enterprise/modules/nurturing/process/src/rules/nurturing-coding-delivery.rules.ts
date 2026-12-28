// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { createHash } from "node:crypto";

import type {
  CioBatchCall,
  NurturingSignal,
  NurturingSignalOf,
} from "@langwatch/enterprise-nurturing-contract";

import { unixSecondsOf } from "./nurturing-customer-io-timestamp.rules.ts";

const CODING_AND_APP_KINDS = [
  "coding_session_stored",
  "coding_active_days",
  "coding_agent_types",
  "coding_terminal_types",
  "coding_repo_count",
  "coding_session_days_first_3",
  "coding_agent_first_session",
  "app_opened",
  "sessions_page_viewed",
  "usage_page_opened",
  "usage_page_viewed",
  "langy_first_message_seen",
] as const;

/** The signals of the coding-agent and app-open facts: Customer.io only, never PostHog. */
type CodingOrAppSignal = NurturingSignalOf<(typeof CODING_AND_APP_KINDS)[number]>;

export function isCodingOrAppSignal(signal: NurturingSignal): signal is CodingOrAppSignal {
  return (CODING_AND_APP_KINDS as readonly string[]).includes(signal.kind);
}

/** Hashed to stay under Customer.io's 191 characters; a longer messageId drops the event. */
function onceMessageId(subject: string): string {
  return createHash("sha256").update(`nurturing-once:${subject}`).digest("hex");
}

/**
 * What Customer.io is told for a coding-agent or app-open signal. The first session is the only
 * one that also tracks an event; a new kind in the list above fails to compile here until handled.
 */
export function fireCodingOrApp(signal: CodingOrAppSignal): CioBatchCall[] {
  const { userId } = signal;
  switch (signal.kind) {
    // Every active member hears these, the admin among them: memberFactTraits.
    case "coding_session_stored":
    case "coding_agent_types":
    case "coding_terminal_types":
    case "coding_repo_count":
    case "coding_session_days_first_3":
      return [];
    case "coding_active_days":
      return [
        { type: "identify", userId, traits: { coding_active_days: signal.codingActiveDays } },
      ];
    case "coding_agent_first_session":
      return [
        {
          type: "identify",
          userId,
          traits: {
            coding_first_session_at: unixSecondsOf(signal.occurredAt),
            coding_agent_types: signal.agentTypes,
          },
        },
        {
          type: "track",
          userId,
          event: "coding_agent_first_session",
          properties: { agent_type: signal.agentType, project_id: signal.projectId },
          // Per organization too: a person's second organization is a second event.
          messageId: onceMessageId(`${signal.kind}:${signal.sourceEventId}:${userId}`),
        },
      ];
    case "app_opened":
      return [
        {
          type: "identify",
          userId,
          traits: { app_last_opened_at: unixSecondsOf(signal.occurredAt) },
        },
      ];
    case "sessions_page_viewed":
      return [
        { type: "track", userId, event: "sessions_page_viewed", properties: { page: signal.page } },
      ];
    case "usage_page_opened":
      return [
        {
          type: "identify",
          userId,
          traits: { usage_page_viewed_at: unixSecondsOf(signal.occurredAt) },
        },
      ];
    case "usage_page_viewed":
      return [
        {
          type: "track",
          userId,
          event: "usage_page_viewed",
          properties: { page: signal.page },
          // A send with a lost reply is retried; Customer.io drops a repeated messageId.
          messageId: onceMessageId(`${signal.kind}:${userId}`),
        },
      ];
    case "langy_first_message_seen":
      return [{ type: "identify", userId, traits: { saw_langy_first_message: true } }];
    default: {
      signal satisfies never;
      return [];
    }
  }
}

/** own_coding_last_session_at: the person's latest own session. */
export function fireOwnCodingLastSession(
  signal: NurturingSignalOf<"own_coding_session_stored">,
): CioBatchCall[] {
  return [
    {
      type: "identify",
      userId: signal.userId,
      traits: { own_coding_last_session_at: unixSecondsOf(signal.occurredAt) },
    },
  ];
}

/** own_coding_first_session_at, first recorded across orgs, set once: only the claim's winner. */
export function fireOwnCodingFirstSession(
  signal: NurturingSignalOf<"own_coding_session_stored">,
): CioBatchCall[] {
  return [
    {
      type: "identify",
      userId: signal.userId,
      traits: { own_coding_first_session_at: unixSecondsOf(signal.firstOccurredAt) },
    },
  ];
}
