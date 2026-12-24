import type { Instant } from "@langwatch/time";

import type { CliResultDigest } from "./cards/digest.ts";
import type { CliToolResult } from "./cards/tool-result.ts";
import type {
  LangyConversationAccess,
  LangyConversationOrigin,
  LangyConversationVisibility,
} from "./constants.ts";
import type { LangyEventCursor } from "./event-sourcing/contracts/cursor.ts";
import type { LangyConversationTurnWireEvent } from "./event-sourcing/contracts/turn-wire.ts";
import type { LangyMessagePart } from "./json.ts";
import type { LangyCredentialSession, LangyCredentials, LangyMirrorTier } from "./langy.ts";

export type LangyConversationListItem = {
  id: string;
  title: string | null;
  isShared: boolean;
  isOwn: boolean;
  /** Whether the person started it in the panel, or a module started it for them as a run. */
  origin: LangyConversationOrigin;
  /** `team`: the project's team reads and writes it; `private`: its owner alone (ADR-232). */
  visibility: LangyConversationVisibility;
  /** `closed`: a team conversation its starter no longer belongs to; title only, no messages. */
  access: LangyConversationAccess;
  lastActivityAt: Instant;
  messageCount: number;
};

export type LangyConversationDetail = LangyConversationListItem & {
  status: string;
  currentTurnId: string | null;
  lastError: string | null;
  lastModel: string | null;
  eventCursor: LangyEventCursor | null;
  /** Who started it (the fold's first writer); server only, the detail DTO never carries it. */
  ownerUserId: string;
};

export type LangyConversationListCursor = {
  lastActivityAtMs: number | null;
  id: string;
};

export type LangyConversationListPage = {
  items: LangyConversationListItem[];
  nextCursor: LangyConversationListCursor | null;
};

export type LangyMessageRow = {
  id: string;
  role: "user" | "assistant" | "tool" | "system";
  parts: unknown[];
  /** Who sent it, when the row knows; an answer and an imported message have no author. */
  userId?: string | null;
  createdAt: Instant;
};

export type LangyConversationEventPage = {
  events: LangyConversationTurnWireEvent[];
  cursor: LangyEventCursor;
  truncated: boolean;
};

export type LangyStartConversationTurnInput = {
  projectId: string;
  idempotencyKey: string;
  session: LangyCredentialSession;
  requestedConversationId: string | null;
  adoptConversationId?: boolean;
  messages: {
    role: "user" | "assistant" | "system";
    parts: LangyMessagePart[];
  }[];
  modelOverride?: string;
  isRetry: boolean;
  turnContext: object;
  /** Asked for a new conversation; team only where team Langy is released, else private. */
  visibility?: LangyConversationVisibility;
  /** The API key that started the turn; absent for one the person started in the app. */
  startedByApiKeyId?: string;
};

export type LangyTurnResultInput = {
  projectId: string;
  conversationId: string;
  turnId: string;
  status: "completed" | "failed";
  text?: string;
  toolCalls?: LangyFinalToolCall[];
  errorCode?: string;
};

export type LangyFinalToolCall = {
  id: string;
  name: string;
  input?: unknown;
  output?: string;
  isError?: boolean;
  digest?: CliResultDigest;
  result?: CliToolResult;
  /**
   * The call ran in the folder the developer shared from their own machine
   * (ADR-129) rather than in the sandbox. Absent means the sandbox.
   */
  local?: boolean;
};

export type LangyConversationTurnCapability = {
  ensureConversation(input: {
    projectId: string;
    userId: string;
    conversationId?: string | null;
    adoptUnknownId?: boolean;
  }): Promise<{ id: string; isNew: boolean }>;
  findByIdVisible(input: {
    id: string;
    projectId: string;
    userId: string;
  }): Promise<{ isOwn: boolean; currentTurnId: string | null; status: string } | null>;
  findPendingHandoff(input: {
    projectId: string;
    conversationId: string;
  }): Promise<{ token: string; turnId: string } | null>;
  findRunToken(input: { projectId: string; conversationId: string }): Promise<string | null>;
  acceptTurn(input: {
    projectId: string;
    conversationId: string;
    turnId?: string;
    questionParts?: LangyMessagePart[];
    model?: string;
    conversationStart?: object;
    userMessage?: object;
    consumeHandoffTurnId?: string;
  }): Promise<{ turnId: string }>;
  finalizeTurn(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
    parts: LangyMessagePart[];
    outcome?: "completed" | "failed" | "stopped";
    error?: string | null;
  }): Promise<{ messageId: string }>;
};

export type LangyCredentialTurnCapability = {
  getOrProvision(input: {
    projectId: string;
    session: LangyCredentialSession;
    mintSessionKey?: boolean;
    mintGithubToken?: boolean;
  }): Promise<LangyCredentials>;
  findEgressAllowlist(input: { projectId: string }): Promise<string[] | null>;
  resolveMirrorTier(input: { projectId: string }): Promise<LangyMirrorTier>;
  findModelsAllowed(input: { projectId: string; organizationId: string }): Promise<string[] | null>;
};

export type LangyMessageTurnCapability = {
  findAllByConversation(input: {
    conversationId: string;
    projectId: string;
  }): Promise<LangyMessageRow[]>;
};

export type LangyTurnAdmissionClaim =
  | { kind: "claimed"; claimToken: string; conversationId: string; turnId: string }
  | { kind: "replay"; conversationId: string; turnId: string }
  | { kind: "pending" }
  | { kind: "busy" }
  | { kind: "mismatch" };

export type LangyRelayRejection =
  | "malformed-envelope"
  | "no-run-token"
  | "bad-signature"
  | "wrong-turn"
  | "invalid-payload";

export type LangyRelayOutcome =
  | { status: "applied" }
  | { status: "terminal" }
  | { status: "duplicate" }
  | { status: "rejected"; reason: LangyRelayRejection };

export type LangyRelayConnection = {
  readonly pinnedTurn: {
    projectId: string;
    conversationId: string;
    turnId: string;
  } | null;
  handle(raw: unknown): Promise<LangyRelayOutcome>;
};

export type LangyTurnAdmissionCapability = {
  claim(input: {
    projectId: string;
    userId: string;
    idempotencyKey: string;
    conversationId: string;
    turnId: string;
  }): Promise<LangyTurnAdmissionClaim>;
  commit(input: {
    projectId: string;
    userId: string;
    idempotencyKey: string;
    conversationId: string;
    turnId: string;
    claimToken: string;
  }): Promise<void>;
  abort(input: {
    projectId: string;
    userId: string;
    idempotencyKey: string;
    conversationId: string;
    turnId: string;
    claimToken: string;
  }): Promise<void>;
  confirmAccepted(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
  }): Promise<void>;
  release(input: { projectId: string; conversationId: string; turnId?: string }): Promise<void>;
};
