import {
  type LangyConversationDetail as ContractConversationDetail,
  type LangyConversationEventPage,
  type LangyConversationTurnData,
  type LangyConversationListCursor as ContractConversationListCursor,
  type LangyConversationListPage as ContractConversationListPage,
  type LangyMessageRow as ContractMessageRow,
  type LangyCredentialSession,
  type LangyEgressAllowlist,
  langyEgressProjectInputSchema,
  type LangyRelayConnection,
  langySetEgressInputSchema,
  type LangyStartConversationTurnInput,
  type LangyStopTurnInput,
  type LangyTurnResultInput,
  type LangyLocalRecord,
  type LangyTurnFacts,
  type LangyTurnOutcomeCounts,
  type LangyTurnCost,
  type LangyTurnSource,
  type LangyUsageCount,
} from "@langwatch/langy-contract";

import type { LangyConversationCommands } from "../eventing/langy-conversation.commands.ts";
import {
  type LangyConversationService,
  type LangyConversationEventsReader,
  type LangyConversationRuntime,
} from "../features/conversation/services/langy-conversation.service.ts";
import type {
  LangyCiFollowUpTurn,
  LangyStartedTurn,
  StartConversationTurnInput,
} from "../features/turn/services/langy-turn-shared.service.ts";
import type { LangyTurnService } from "../features/turn/services/langy-turn.service.ts";
import type { LatestControlRequestReading } from "../rules/langy-local-control-request-state.rules.ts";
import type { LangyCredentialService } from "./langy-credential.service.ts";
import type { LangyFeedbackPromptService } from "./langy-feedback-prompt.service.ts";
import type { LangyMessageService } from "./langy-message.service.ts";
import type { AskTeam } from "./langy-team-read-gate.service.ts";

/**
 * How this process opens a relay connection for a conversation runtime.
 */
export type OpenLangyRelay = (conversations: LangyService) => LangyRelayConnection;

export type { LangyConversationCommands, LangyConversationEventsReader, LangyConversationRuntime };

/**
 * The Langy feature's own conversation-and-turn service: the full surface
 * `LangyModule` forwards from. Folded out of the contract package per
 * ADR-133 (the flagged "contract-service" shape); now the sole definition.
 */
export class LangyService {
  private readonly feedbackPrompt: LangyFeedbackPromptService;
  private readonly conversations: LangyConversationService;
  private readonly turns: LangyTurnService;
  private readonly messages: LangyMessageService;
  private readonly credentials: LangyCredentialService;
  private readonly openRelay: OpenLangyRelay;

  private constructor({
    feedbackPrompt,
    conversations,
    turns,
    messages,
    credentials,
    openRelay,
  }: {
    feedbackPrompt: LangyFeedbackPromptService;
    conversations: LangyConversationService;
    turns: LangyTurnService;
    messages: LangyMessageService;
    credentials: LangyCredentialService;
    openRelay: OpenLangyRelay;
  }) {
    this.feedbackPrompt = feedbackPrompt;
    this.conversations = conversations;
    this.turns = turns;
    this.messages = messages;
    this.credentials = credentials;
    this.openRelay = openRelay;
  }

  /** Builds the process-owned capability from the complete Langy services. */
  static create(options: {
    conversations: LangyConversationService;
    turns: LangyTurnService;
    messages: LangyMessageService;
    credentials: LangyCredentialService;
    feedbackPrompt: LangyFeedbackPromptService;
    openRelay: OpenLangyRelay;
  }): LangyService {
    return new LangyService({
      feedbackPrompt: options.feedbackPrompt,
      conversations: options.conversations,
      turns: options.turns,
      messages: options.messages,
      credentials: options.credentials,
      openRelay: options.openRelay,
    });
  }

  openRelayConnection(): LangyRelayConnection {
    return this.openRelay(this);
  }

  async stopTurn(input: LangyStopTurnInput & { userId: string }): Promise<void> {
    await this.turns.stopTurn(input);
  }

  findEgressAllowlist(input: { projectId: string }): Promise<LangyEgressAllowlist | null> {
    const projectId = langyEgressProjectInputSchema.parse(input).projectId;

    return this.credentials.findEgressAllowlist({ projectId });
  }

  setEgressAllowlist(input: {
    projectId: string;
    allowlist: LangyEgressAllowlist;
  }): Promise<LangyEgressAllowlist> {
    const { projectId, allowlist } = langySetEgressInputSchema.parse(input);

    return this.credentials.setEgressAllowlist({ projectId, allowlist });
  }

  countUsage(input: { projectIds: readonly string[]; since?: number }): Promise<LangyUsageCount> {
    return this.conversations.countUsage(input);
  }

  findTurnOutcomeCounts(input: {
    projectIds: readonly string[];
    since: number;
    until: number;
  }): Promise<LangyTurnOutcomeCounts> {
    return this.conversations.findTurnOutcomeCounts(input);
  }

  getTurnFacts(input: { projectId: string; conversationId: string }): Promise<LangyTurnFacts[]> {
    return this.conversations.getTurnFacts(input);
  }

  getPage(input: {
    projectId: string;
    userId: string;
    limit: number;
    cursor?: ContractConversationListCursor;
    query?: string;
  }): Promise<ContractConversationListPage> {
    return this.conversations.getPage(input);
  }

  findRecentTeamConversationIds(input: { projectId: string; limit: number }): Promise<string[]> {
    return this.conversations.findRecentTeamConversationIds(input);
  }

  getEventsAfter(input: {
    projectId: string;
    conversationId: string;
    userId: string;
    after: { acceptedAt: number; eventId: string };
  }): Promise<LangyConversationEventPage> {
    return this.conversations.getEventsAfter(input);
  }

  /** One turn's projected state for a caller who may see its conversation. */
  findTurn(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
    userId: string;
  }): Promise<LangyConversationTurnData[]> {
    return this.conversations.findTurn(input);
  }

  /** Writes one line into the transcript without starting a turn (ADR-129). */
  recordUserMessage(
    input: Parameters<LangyConversationService["recordUserMessage"]>[0],
  ): ReturnType<LangyConversationService["recordUserMessage"]> {
    return this.conversations.recordUserMessage(input);
  }

  /** Every card the developer's machine raised in one conversation (ADR-129). */
  getLocalRecord(input: {
    projectId: string;
    conversationId: string;
    userId: string;
  }): Promise<LangyLocalRecord> {
    return this.conversations.getLocalRecord(input);
  }

  /** The latest request to share a folder, and whether a folder connected through it. */
  getLatestLocalControlRequest(input: {
    projectId: string;
    conversationId: string;
  }): Promise<LatestControlRequestReading> {
    return this.conversations.getLatestLocalControlRequest(input);
  }

  findByIdVisible(input: {
    id: string;
    projectId: string;
    userId: string;
    /** The caller's one team answer, when it holds one (ADR-232); absent, asked for the person. */
    team?: AskTeam;
  }): Promise<ContractConversationDetail | null> {
    return this.conversations.findByIdVisible(input);
  }

  getById(input: {
    id: string;
    projectId: string;
    userId: string;
  }): Promise<ContractConversationDetail> {
    return this.conversations.getById(input);
  }

  /** The conversation as the reader's list shows it, closed ones included (ADR-232). */
  findShownById(input: {
    id: string;
    projectId: string;
    userId: string;
  }): Promise<ContractConversationDetail | null> {
    return this.conversations.findShownById(input);
  }

  getAllByConversation(input: {
    conversationId: string;
    projectId: string;
    userId: string;
  }): Promise<ContractMessageRow[]> {
    return this.messages.getAllByConversation(input);
  }

  deleteById(input: { id: string; projectId: string; userId: string }): Promise<boolean> {
    return this.conversations.deleteById(input);
  }

  updateById(input: {
    id: string;
    projectId: string;
    userId: string;
    title?: string | null;
    isShared?: boolean;
  }): Promise<ContractConversationDetail> {
    return this.conversations.updateById(input);
  }

  forkById(input: {
    id: string;
    projectId: string;
    userId: string;
  }): Promise<{ conversation: ContractConversationDetail }> {
    return this.conversations.forkById(input);
  }

  startConversationTurn(
    input: LangyStartConversationTurnInput,
  ): Promise<{ conversationId: string; turnId: string }> {
    return this.turns.startConversationTurn(input);
  }

  /** A turn nobody is at the keyboard for, as a person or as the team, in a run conversation. */
  startUnattendedTurn(
    input: LangyStartConversationTurnInput & {
      unattended: NonNullable<StartConversationTurnInput["unattended"]>;
    },
  ): Promise<{ conversationId: string; turnId: string }> {
    return this.turns.startConversationTurn(input);
  }

  /** A member's post, queued on the server while the conversation is busy (ADR-232 d9). */
  startMemberPost(
    input: LangyStartConversationTurnInput & { queueWhenBusy?: boolean; isOldestQueued?: boolean },
  ): Promise<LangyStartedTurn> {
    return this.turns.startConversationTurn(input);
  }

  /** Who holds the conversation for this reader, archived and missing included. */
  findOwnership(
    input: Parameters<LangyConversationService["findOwnership"]>[0],
  ): ReturnType<LangyConversationService["findOwnership"]> {
    return this.conversations.findOwnership(input);
  }

  /** A queued post that will never start, so the next one may. */
  dropQueuedMessage(
    input: Parameters<LangyConversationService["dropQueuedMessage"]>[0],
  ): ReturnType<LangyConversationService["dropQueuedMessage"]> {
    return this.conversations.dropQueuedMessage(input);
  }

  /** A turn CI started on a pull request Langy opened, in the conversation that opened it. */
  startCiFollowUpTurn(
    input: LangyStartConversationTurnInput & {
      ciFollowUp: LangyCiFollowUpTurn;
    },
  ): Promise<{ conversationId: string; turnId: string }> {
    return this.turns.startConversationTurn(input);
  }

  warmConversationWorker(input: {
    projectId: string;
    session: LangyCredentialSession;
    requestedConversationId: string | null;
    modelOverride?: string;
  }): Promise<{ conversationId: string | null; warmed: boolean }> {
    return this.turns.warmConversationWorker(input);
  }

  findModelsAllowedForProject(projectId: string): Promise<string[] | null> {
    return this.credentials.findModelsAllowedForProject(projectId);
  }

  revokeWorkerSessionKey(input: {
    apiKeyId: string;
    projectId: string;
  }): Promise<"revoked" | "already_revoked" | "not_found" | "refused"> {
    return this.credentials.revokeWorkerSessionKey(input);
  }

  shouldAskFeedback(input: {
    userId: string;
    conversationId: string;
    assistantAnswerCount: number;
  }): Promise<boolean> {
    return this.feedbackPrompt.shouldAsk(input);
  }

  markFeedbackShown(input: { userId: string; conversationId: string }): Promise<void> {
    return this.feedbackPrompt.markShown(input);
  }

  turnExists(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
  }): Promise<boolean> {
    return this.conversations.turnExists(input);
  }

  /** A team turn's source, for a server-side handler of that turn (ADR-232 decision 15). */
  findTurnSource(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
  }): Promise<LangyTurnSource[]> {
    return this.conversations.findTurnSource(input);
  }

  /** What a turn's priced model calls cost so far (ADR-232 decision 20). */
  findTurnCost(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
  }): Promise<LangyTurnCost[]> {
    return this.conversations.findTurnCost(input);
  }

  ingestAgentTurnResult(input: LangyTurnResultInput): Promise<void> {
    return this.conversations.ingestAgentTurnResult(input);
  }

  findRunToken(input: { projectId: string; conversationId: string }): Promise<string | null> {
    return this.conversations.findRunToken(input);
  }

  recordToolCallStarted(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
    toolCallId: string;
    toolName: string;
    command?: string;
    input?: unknown;
  }): Promise<void> {
    return this.conversations.recordToolCallStarted(input);
  }

  recordToolCallCompleted(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
    toolCallId: string;
    toolName: string;
    isError?: boolean;
    command?: string;
    input?: unknown;
    durationMs?: number;
    errorText?: string;
  }): Promise<void> {
    return this.conversations.recordToolCallCompleted(input);
  }

  recordTurnHandoff(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
    token: string;
  }): Promise<void> {
    return this.conversations.recordTurnHandoff(input);
  }

  recordPlanUpdated(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
    items: { content: string; status: string }[];
  }): Promise<void> {
    return this.conversations.recordPlanUpdated(input);
  }
}
