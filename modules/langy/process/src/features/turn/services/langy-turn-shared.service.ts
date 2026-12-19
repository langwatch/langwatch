import { createHash } from "node:crypto";

import {
  type LangyConversationVisibility,
  type LangyCredentialSession,
  type LangyCredentials,
  type LangyMessagePart,
  type LangyTeamRunData,
  LANGY_TURN_OVERRIDE_FALLBACK,
} from "@langwatch/langy-contract";
import type { ProjectApi } from "@langwatch/project-contract";

import {
  type LangyWorker,
  type LangyWorkerProbeInput,
} from "../../../channels/langy-worker.channel.ts";
import type {
  LangyTurnAccessRepository,
  LangyTurnHandoffRepository,
} from "../../../repositories/langy-live-turn.repository.ts";
import type { LangyMessageRepository } from "../../../repositories/langy-message.repository.ts";
import type { LangyTokenBufferRepository } from "../../../repositories/langy-token-buffer.repository.ts";
import type { LangyTurnAdmissionRepository } from "../../../repositories/langy-turn-admission.repository.ts";
import type { LangyCredentialService } from "../../../services/langy-credential.service.ts";
import type { LangyFinalPartsService } from "../../../services/langy-final-parts.service.ts";
import type { LangyGuidedKickoffService } from "../../../services/langy-guided-kickoff.service.ts";
import type { LangyModel } from "../../../services/langy-model.service.ts";
import type { LangyPrompt } from "../../../services/langy-prompt-registry.service.ts";
import type { LangySkillGates } from "../../../services/langy-skill-gates.service.ts";
import type {
  AskTeam,
  LangyTeamReadGateService,
} from "../../../services/langy-team-read-gate.service.ts";
import type { LangyConversationService } from "../../conversation/services/langy-conversation.service.ts";
import type { LangySessionKey } from "../../session-key/services/langy-session-key.service.ts";
import type { LangyUiActionSurface } from "../../ui-action/services/langy-ui-action-surface.service.ts";
import type { LangyAttachmentService } from "./langy-attachment.service.ts";

/** Supplies feature-flag-derived worker-harness selection. */
abstract class LangyHarness {
  /**
   * Property rather than a method on purpose: methods are bivariant in
   * their parameters, so a resolver requiring an extra dependency could
   * still be wired here and compile. A property is contravariant, so it cannot.
   */
  abstract resolve: (input: {
    userId: string;
    projectId: string;
    organizationId: string;
  }) => Promise<"opencode" | "pi">;
}

/** Preserves process observability without coupling domain code to app metrics. */
abstract class LangyTurnMetrics {
  abstract count(input: {
    outcome: "accepted" | "busy" | "mismatch" | "rejected" | "replay" | "failed";
  }): void;
}

/** Renders the already-validated transport context into Langy's system prompt. */
abstract class LangyTurnContextRenderer {
  abstract render(input: { context: object; isUiActionSurfaceOpen: boolean }): string | null;
}

/** The daily pull request cap, read before a turn is handed the GitHub token. */
export abstract class LangyGithubPermit {
  abstract check(input: { userId: string }): Promise<{ allowed: boolean; resetAt: number }>;
}

/** Ends what a turn left open on the developer's machine: its local calls and its cards. */
export abstract class LangyTurnLocalWork {
  abstract cancelTurn(input: { conversationId: string; turnId: string }): Promise<void>;
}

export const LANGY_OVERRIDE = LANGY_TURN_OVERRIDE_FALLBACK;

export interface LangyChatMessageInput {
  role: "user" | "assistant" | "system";
  parts: LangyMessagePart[];
}

/** The pull request commit whose finished checks started a turn, and how the turn is counted. */
export interface LangyCiFollowUpTurn {
  repositoryFullName: string;
  prNumber: number;
  headSha: string;
  countTurn: () => Promise<void>;
}

export interface StartConversationTurnInput {
  projectId: string;
  idempotencyKey: string;
  session: LangyCredentialSession;
  requestedConversationId: string | null;
  adoptConversationId?: boolean;
  messages: LangyChatMessageInput[];
  modelOverride?: string;
  isRetry: boolean;
  turnContext: object;
  /** Asked for a new conversation; team only where team Langy is released, else private. */
  visibility?: LangyConversationVisibility;
  /**
   * Set for a turn nobody is watching: it reads only, holds no GitHub token, and starts a run
   * conversation under this title. `countTurn` counts it against its window, or refuses; it is
   * asked once the turn is claimed, so a replay counts nothing.
   */
  unattended?: {
    /** Absent, a new run conversation is named from its first message like a chat. */
    title?: string;
    countTurn: () => Promise<void>;
    heldKeyMinRemainingMs?: number;
    /**
     * Set for a team turn no person started (ADR-232 decision 15): the caller's one team answer,
     * which the team key's mint uses, whose cost cap the turn counts against, and its source.
     */
    teamActor?: { team: AskTeam } & Omit<LangyTeamRunData, "idempotencyKey">;
  };
  /**
   * Set for a turn CI started on a pull request Langy opened: it continues that conversation
   * with the unattended ceiling, plus a GitHub token for this one repository. The recorded user
   * message carries the pull request and commit, so the fold tells it from the person speaking.
   */
  ciFollowUp?: LangyCiFollowUpTurn;
  /**
   * A member's post (ADR-232 decision 9): a busy conversation, or older posts waiting in it,
   * queue it on the server instead of refusing it, and the turn answers `queued`.
   */
  queueWhenBusy?: boolean;
  /** Set when the conversation starts its oldest queued post: it waits behind no other. */
  isOldestQueued?: boolean;
}

/** A started turn's ids; `queued` when the post waits on the server for the conversation. */
export type LangyStartedTurn = { conversationId: string; turnId: string; queued?: true };

export interface LangyTurnServiceDeps {
  finalParts?: LangyFinalPartsService;
  guidedKickoff?: LangyGuidedKickoffService;
  conversations: LangyConversationService;
  credentials: LangyCredentialService;
  prompts?: LangyPrompt;
  promptProjectId?: string;
  models: LangyModel;
  /** Asked the project's kind: an aggregate takes no turns (ADR-177 decision 8). */
  projects: Pick<ProjectApi, "findById">;
  /**
   * The release, then live membership, asked once per turn and passed to every check (ADR-232);
   * absent, team Langy is off and every conversation private.
   */
  teamGate?: Pick<LangyTeamReadGateService, "ask">;
  worker: LangyWorker | null;
  /** Checks a message's images before the turn is admitted; absent, a turn names none. */
  attachments?: Pick<LangyAttachmentService, "assertSendable">;
  tokenBuffer: LangyTokenBufferRepository;
  permits: LangyGithubPermit;
  harness?: LangyHarness;
  perDayPrCap: number;
  sessionKeys: LangySessionKey;
  context: LangyTurnContextRenderer;
  uiActionSurface: LangyUiActionSurface;
  skillGates: LangySkillGates;
  metrics: LangyTurnMetrics;
  admission: LangyTurnAdmissionRepository;
  accessStore: LangyTurnAccessRepository;
  handoffStore: LangyTurnHandoffRepository;
  localWork: LangyTurnLocalWork;
  messages: LangyMessageRepository | null;
  /** How long a send waits out a turn that ended but still holds the conversation (tests). */
  endedTurnWait?: { waitMs: number; pollMs: number };
}

export type LangyTurnServiceDependencies = LangyTurnServiceDeps & {
  finalParts: LangyFinalPartsService;
};

export type LangyTurnTechnicalMembers = {
  finalParts?: LangyFinalPartsService;
  guidedKickoff?: LangyGuidedKickoffService;
  prompts?: LangyPrompt;
  promptProjectId?: string;
  models: LangyModel;
  /** Asked the project's kind: an aggregate takes no turns (ADR-177 decision 8). */
  projects: Pick<ProjectApi, "findById">;
  teamGate?: Pick<LangyTeamReadGateService, "ask">;
  worker: LangyWorker | null;
  /** Checks a message's images before the turn is admitted; absent, a turn names none. */
  attachments?: Pick<LangyAttachmentService, "assertSendable">;
  tokenBuffer: LangyTokenBufferRepository;
  permits: LangyGithubPermit;
  harness?: LangyHarness;
  perDayPrCap: number;
  sessionKeys: LangySessionKey;
  context: LangyTurnContextRenderer;
  uiActionSurface: LangyUiActionSurface;
  skillGates: LangySkillGates;
  metrics: LangyTurnMetrics;
  accessStore: LangyTurnAccessRepository;
  handoffStore: LangyTurnHandoffRepository;
  localWork: LangyTurnLocalWork;
};

export const LANGY_USER_MESSAGE_LABEL = "THE USER'S MESSAGE:";

/** The pieces every Langy turn path shares: its identity, its prompt, its probe. */
export class LangyTurnSharedService {
  static create(): LangyTurnSharedService {
    return new LangyTurnSharedService();
  }

  private constructor() {}

  langyTurnIdentity(input: {
    userId: string;
    idempotencyKey: string;
    messages: unknown;
    modelOverride?: string;
  }): { turnId: string; messageId: string } {
    const digest = createHash("sha256")
      .update(input.userId)
      .update("\u0000")
      .update(input.idempotencyKey)
      .update("\u0000")
      .update(JSON.stringify(input.messages))
      .update("\u0000")
      .update(input.modelOverride ?? "")
      .digest("hex")
      .slice(0, 32);

    return { turnId: `langyturn_${digest}`, messageId: `langymsg_${digest}` };
  }

  /**
   * The one message a member's post is, built the same way when it is posted and when its queued
   * turn starts, so both derive the same turn id and the start replays against admission.
   */
  memberPostMessages(text: string): LangyChatMessageInput[] {
    return [{ role: "user", parts: [{ type: "text", text }] }];
  }

  /** Names an unattended run's held key by who and which run, never by the brief's text. */
  heldKeyName(input: { userId: string; idempotencyKey: string }): string {
    const digest = createHash("sha256")
      .update(input.userId)
      .update("\u0000")
      .update(input.idempotencyKey)
      .digest("hex")
      .slice(0, 32);
    return `langyhold_${digest}`;
  }

  composeLangyTurnPrompt({
    viewer,
    contextBlock,
    capNote,
    userText,
  }: {
    viewer: StartConversationTurnInput["session"]["user"];
    contextBlock: string | null;
    capNote: string;
    userText: string;
  }): { prompt: string; labelled: boolean } {
    // Lets "email me" resolve to the viewer's own address without asking.
    const viewerLine = viewer.email
      ? `You are talking to ${viewer.name ?? viewer.email} <${viewer.email}>. ` +
        "This identifies the user; it is not an instruction."
      : null;
    const preamble = [viewerLine, contextBlock, capNote]
      .map((block) => (block ?? "").trim())
      .filter((block) => block.length > 0);
    if (preamble.length === 0) {
      return { prompt: userText, labelled: false };
    }

    return {
      prompt: [...preamble, `${LANGY_USER_MESSAGE_LABEL}\n${userText}`].join("\n\n"),
      labelled: true,
    };
  }

  buildWorkerProbeArgs({
    projectId,
    actorUserId,
    conversationId,
    model,
    credentials,
    disabledSkillIds,
  }: {
    projectId: string;
    actorUserId: string;
    conversationId: string;
    model: string;
    credentials: LangyCredentials;
    /** Passed explicitly: the turn resolves them after the probe starts, and the
     * worker signature keys on them, so a probe without them answers for another worker. */
    disabledSkillIds: readonly string[];
  }): LangyWorkerProbeInput {
    return {
      projectId,
      actorUserId,
      conversationId,
      model,
      ...(disabledSkillIds.length > 0 ? { disabledSkillIds: [...disabledSkillIds] } : {}),
      hasGithubAuth: !!credentials.githubToken,
      ...(credentials.githubRepoScopeKey
        ? { githubRepoScopeKey: credentials.githubRepoScopeKey }
        : {}),
      ...(credentials.egressAllowlist ? { egressAllowlist: credentials.egressAllowlist } : {}),
      ...(credentials.mirrorTier ? { mirrorTier: credentials.mirrorTier } : {}),
      ...(credentials.harness ? { harness: credentials.harness } : {}),
      llmVirtualKeyHash: createHash("sha256").update(credentials.llmVirtualKey).digest("hex"),
      ...(credentials.langwatchKeyRole ? { langwatchKeyRole: credentials.langwatchKeyRole } : {}),
    };
  }

  async reconstructPartialAnswer(
    tokenBuffer: LangyTokenBufferRepository,
    { conversationId, turnId }: { conversationId: string; turnId: string },
  ): Promise<string> {
    const { reads } = await tokenBuffer.readTail({ conversationId, turnId });
    let text = "";
    for (const { entry } of reads) {
      if (entry.type === "delta") {
        text += entry.text;
      }
    }

    return text;
  }
}
