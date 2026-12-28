import type { LangyConversationVisibility, LangyUsageCount } from "@langwatch/langy-contract";

import type { LangyConversationOwnership } from "../rules/langy-conversation-scope.rules.ts";
import type { LangyTurnFactRow, LangyTurnOutcomeRow } from "../rules/langy-turn-facts.rules.ts";

export interface LangyConversationRow {
  id: string;
  userId: string;
  title: string | null;
  isShared: boolean;
  /** `interactive` or `run`, as the fold stored it. */
  origin: string;
  /** `team` or `private`; a row folded before the column reads as private. */
  visibility: LangyConversationVisibility;
  status: string;
  /**
   * The turn the conversation has IN FLIGHT right now, or null when none.
   * The durable answer to "which turn would a Stop stop?" - a tab only
   * learns a turn id from its own send, so an adopted turn needs this too.
   */
  currentTurnId: string | null;
  lastError: string | null;
  /**
   * The model the latest accepted turn ran on, or null before any turn
   * recorded one. Reopening the conversation seeds the composer from it.
   */
  lastModel: string | null;
  messageCount: number;
  lastActivityAtMs: number;
  /**
   * Raw nullable value the read ordered by; unlike lastActivityAtMs, this never falls back. The
   * last activity, or the creation time for `findVisibleTeamRowsByCreation`.
   */
  cursorActivityAtMs?: number | null;
  createdAtMs: number;
  /**
   * The projection's event cursor (ADR-059): the snapshot position the client
   * folds its durable tail from. Optional so list reads may omit it.
   */
  eventCursor?: { acceptedAt: number; eventId: string } | null;
}

/** The resume columns of one conversation's projection row; null columns are data, not absence. */
export interface LangyConversationResumeState {
  pendingHandoff: { token: string; turnId: string } | null;
  runToken: string | null;
}

/** Stable keyset cursor for the recent-conversations ordering: the row's list time and id. */
export interface LangyConversationListCursor {
  lastActivityAtMs: number | null;
  id: string;
}

/** Which team rows a list read holds: every one (a member), or none. Absent: own and shared. */
export type LangyConversationListTeamRows = "all" | "none";

/** Where a read by creation time resumes; a null id keeps every row created at that time. */
export interface LangyConversationCreatedBefore {
  createdAtMs: number;
  id: string | null;
}

/** Application-facing reads over the rebuildable operational projection. */
export abstract class LangyConversationRepository {
  /** The usage report's counts; the caller never passes an empty project list. */
  abstract countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<LangyUsageCount>;

  /**
   * The first `limit` turns created in `[since, until)`, oldest first, with owner, latest model and
   * failed calls; `truncated` when more exist. Never an empty project list.
   */
  abstract findTurnOutcomeRows(input: {
    projectIds: readonly string[];
    since: number;
    until: number;
    limit: number;
  }): Promise<{ rows: LangyTurnOutcomeRow[]; truncated: boolean }>;

  /** Every turn of one conversation, oldest first; empty when the project holds none. */
  abstract findConversationTurnFactRows(input: {
    projectId: string;
    conversationId: string;
  }): Promise<LangyTurnFactRow[]>;

  /** Whether the project holds the conversation, archived or not. */
  abstract conversationExists(input: {
    projectId: string;
    conversationId: string;
  }): Promise<boolean>;

  /**
   * The user's own conversation, a shared one, or with `includeTeam` a team one: the caller asked
   * membership live (ADR-232). Throws `LangyConversationNotFoundError` for anything else.
   */
  abstract getVisibleById(params: {
    id: string;
    projectId: string;
    userId: string;
    includeTeam?: boolean;
  }): Promise<LangyConversationRow>;

  abstract findOwnership(params: {
    id: string;
    projectId: string;
    userId: string;
  }): Promise<LangyConversationOwnership>;

  /** Own and shared conversations, plus or minus the team ones, newest activity first. */
  abstract findAllForUser(params: {
    projectId: string;
    userId: string;
    teamRows?: LangyConversationListTeamRows;
    limit: number;
    cursor?: LangyConversationListCursor;
    query?: string;
  }): Promise<LangyConversationRow[]>;

  /**
   * Team conversations the reader started, newest created first, keyed by creation time: a former
   * member's closed rows, which today are the only team chats they could write in (ADR-232 d9).
   */
  abstract findVisibleTeamRowsByCreation(params: {
    projectId: string;
    userId: string;
    limit: number;
    before?: LangyConversationCreatedBefore;
    query?: string;
  }): Promise<LangyConversationRow[]>;

  /**
   * The project's unarchived team conversations, most recently active first. The caller asked
   * membership live (ADR-232): the read itself checks no reader.
   */
  abstract findRecentTeamConversationIds(params: {
    projectId: string;
    limit: number;
  }): Promise<string[]>;

  /** Conversations of origin `run` created since then, newest first, archived ones included. */
  abstract findRunConversationIds(params: {
    projectId: string;
    sinceMs: number;
    limit: number;
  }): Promise<string[]>;

  /**
   * The user's own unarchived conversations, shared ones included; team ones belong to the
   * team.
   */
  abstract findActiveOwnedIds(params: { projectId: string; userId: string }): Promise<string[]>;

  /** Throws `LangyConversationNotFoundError` when the conversation is missing or archived. */
  abstract getResumeState(params: {
    projectId: string;
    conversationId: string;
  }): Promise<LangyConversationResumeState>;

  /**
   * The turn in flight now, whoever asks: for a caller that already holds the conversation, as a
   * key bound to it does. Null when none runs, or the conversation is missing or archived.
   */
  abstract findCurrentTurnId(params: {
    projectId: string;
    conversationId: string;
  }): Promise<string | null>;

  /**
   * True when this user has sent a turn on this conversation: a turn receipt
   * exists for the triple, written at admission time before any event is
   * folded — the one signal a create is in flight before its projection lands.
   */
  abstract hasAdmittedTurn(params: {
    projectId: string;
    conversationId: string;
    userId: string;
  }): Promise<boolean>;

  /** Checks if a turn projection row exists for the (projectId, conversationId, turnId) triple.
   * Result-ingest rejects forged or mismatched triples before writing (the relay uses HMAC). */
  abstract turnExists(params: {
    projectId: string;
    conversationId: string;
    turnId: string;
  }): Promise<boolean>;
}
