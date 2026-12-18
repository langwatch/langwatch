import { LANGY_TITLE_SOURCE } from "@langwatch/langy-contract";
import { z } from "zod";

import { LANGY_AGENT_DISPATCH_TIMEOUT_MS } from "../channels/langy-worker.channel.ts";

export const langyConversationProcessStateSchema = z.object({
  currentTurnId: z.string().nullable(),
  turnStatus: z.enum(["idle", "running", "completed", "failed"]),
  titleSource: z.enum(LANGY_TITLE_SOURCE),
  /**
   * One-shot latch: automatic title intent already recorded. Only generated
   * at the first successful agent_responded boundary while the title is
   * still derived, never again once set or titleSource leaves "derived".
   */
  autoTitleRequested: z.boolean(),
  archived: z.boolean(),
  /** ADR-048: id of the turn whose resume handoff is pending — identity only. */
  pendingHandoffTurnId: z.string().nullable(),
  /** Members' posts waiting for the running turn to end, oldest first: ids only (ADR-232 d9). */
  queuedTurns: z.array(z.object({ turnId: z.string(), userId: z.string() })).default([]),
  /** The queued turn whose start was asked for and has not been accepted or dropped yet. */
  startingTurnId: z.string().nullable().default(null),
});
export type LangyConversationProcessState = z.infer<typeof langyConversationProcessStateSchema>;

export type LangyWorkerDispatchIntent = z.infer<typeof langyWorkerDispatchIntentSchema>;

export type LangyGenerateTitleIntent = z.infer<typeof langyGenerateTitleIntentSchema>;

export type LangyStartQueuedTurnIntent = z.infer<typeof langyStartQueuedTurnIntentSchema>;

export type LangyProcessEventView = z.infer<typeof langyProcessEventViewSchema>;

/** Typed contracts for the Langy conversation process manager (ADR-049 §4). State holds
 * identities, statuses, and flags only; sensitive data stays in domain tables or Redis. */
export const LANGY_CONVERSATION_PROCESS_NAME = "langyConversation";

/** Margin kept between a worker dispatch timeout and its process lease. */
const LANGY_OUTBOX_LEASE_MARGIN_MS = 30_000;

/** The outbox lease must outlive one accepted worker dispatch. */
export const LANGY_OUTBOX_LEASE_DURATION_MS =
  LANGY_AGENT_DISPATCH_TIMEOUT_MS + LANGY_OUTBOX_LEASE_MARGIN_MS;

export const LANGY_PROCESS_INTENT_TYPES = {
  WORKER_DISPATCH: "langy.conversation.worker_dispatch",
  GENERATE_TITLE: "langy.conversation.generate_title",
  START_QUEUED_TURN: "langy.conversation.start_queued_turn",
} as const;

export const langyWorkerDispatchIntentSchema = z.object({
  conversationId: z.string(),
  turnId: z.string(),
  /**
   * ADR-048: the handed-off turn whose worker-authored resume token the next
   * worker should thread — by id only. The token itself lives in the Redis
   * handoff store and never enters process state or outbox rows.
   */
  resumeFromTurnId: z.string().nullable(),
});

export const langyGenerateTitleIntentSchema = z.object({
  conversationId: z.string(),
  /** The finalized turn that triggered generation (idempotency scope). */
  turnId: z.string(),
});

/** Starts one queued post as its author; the post's words stay in the turn document. */
export const langyStartQueuedTurnIntentSchema = z.object({
  conversationId: z.string(),
  turnId: z.string(),
  userId: z.string(),
});

/**
 * The content-stripped view of a Langy event the decision function receives
 * as its envelope payload: identities and flags only.
 */
export const langyProcessEventViewSchema = z.object({
  turnId: z.string().nullable(),
  outcome: z.enum(["completed", "failed", "stopped"]).nullable(),
  /**
   * metadata_updated: the user set a title; conversation_started: a title chosen at
   * creation. Both are sticky.
   */
  titleTouched: z.boolean(),
  /** member_message_queued: the post's author, who its turn starts as. */
  userId: z.string().nullable().default(null),
});

/** The named resources Langy mints KSUIDs for. */
export const LANGY_ID_RESOURCES = {
  conversation: "langyconv",
  message: "langymsg",
  turn: "langyturn",
  call: "langycall",
  wait: "langywait",
  controlRequest: "langyctlreq",
  instance: "langyinst",
  uiAction: "langyaction",
} as const;
