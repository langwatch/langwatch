import { moduleApi } from "@langwatch/module";
import type { Instant } from "@langwatch/time";

import type {
  AgentCaller,
  AgentLabel,
  AgentRequestKey,
  AgentVersions,
  AgentVersionSelector,
  AssignAgentLabelInput,
  RemoveAgentLabelInput,
} from "./agent-version.ts";
import type {
  RegisterConnectedAgentInput,
  ArchiveAgentCommand,
  CopyAgentCommand,
  CreateAgentCommand,
  UpdateAgentCommand,
} from "./agent.commands.ts";
import type {
  AgentReferenceState,
  AgentCopy,
  AgentHistoryEntry,
  AgentPage,
  AgentOverview,
  AgentOverviewPage,
} from "./agent.queries.ts";
import type * as agentQueriesModule from "./agent.queries.ts";
import type { Agent, AgentWithFields } from "./agent.ts";
import type { VoiceTransport } from "./config/voice.ts";
import type { AgentCallInput, AgentCallContext, AgentCallResult } from "./connected-agent.call.ts";
import type {
  AgentCallSignal,
  AgentConnection,
  AgentConnectAdmission,
  AgentConnectCredentials,
  AgentConnectFramesInput,
  AgentConnectPollInput,
  AgentConnectPollAnswer,
  AgentConnectRegisterAnswer,
  AgentConnectRegisterInput,
  AgentConnectRegisterOutput,
} from "./connected-agent.connection.ts";
import type { CallOutcome, DispatchAgent, DispatchCall } from "./connected-agent.dispatch.ts";
import type { AgentPresence } from "./connected-agent.view.ts";

/** Callable capability exposed by the composed Agent application. */
export interface AgentApi {
  listWorkflowConfigs(input: AgentWorkflowInput): Promise<AgentWorkflowConfig[]>;
  /** Ids of the workflows the project's live agents run, read in one query. */
  listLinkedWorkflowIds(input: { projectId: string }): Promise<string[]>;
  updateWorkflowConfig(input: UpdateAgentWorkflowConfigInput): Promise<void>;
  getPresence(input: {
    projectId: string;
    agents: readonly { id: string; type: string }[];
  }): Promise<Map<string, AgentPresence>>;
  call(input: AgentCallInput, context: AgentCallContext): Promise<AgentCallResult>;
  acceptConnection(connection: AgentConnection, admission: AgentConnectAdmission): Promise<void>;
  connectRegister(
    body: unknown,
    credentials: AgentConnectCredentials,
  ): Promise<AgentConnectRegisterAnswer>;
  registerConnectedAgentInstance(
    input: AgentConnectRegisterInput,
    credentials: AgentConnectCredentials,
  ): Promise<AgentConnectRegisterOutput>;
  connectPoll(
    input: AgentConnectPollInput,
    credentials: AgentConnectCredentials,
  ): Promise<AgentConnectPollAnswer>;
  connectFrames(
    input: AgentConnectFramesInput,
    credentials: AgentConnectCredentials,
  ): Promise<{ accepted: number }>;
  callConnected(input: {
    projectId: string;
    agent: DispatchAgent;
    call: DispatchCall;
    signal?: AgentCallSignal;
  }): Promise<CallOutcome>;
  exists(input: { id: string; projectId: string }): Promise<boolean>;
  registerConnected(input: RegisterConnectedAgentInput): Promise<Agent>;
  /** The voice row a "Talk to it" hang-up saves, deduped by its identity key (#8020). */
  createVoiceAgent(input: {
    id: string;
    projectId: string;
    name: string;
    transport: VoiceTransport;
    agentId: string;
  }): Promise<Agent>;
  hasVoiceAgentForExternalId(input: {
    projectId: string;
    transport: VoiceTransport;
    agentExternalId: string;
  }): Promise<boolean>;
  touchLastSeenAt(input: { id: string; projectId: string; at: Instant }): Promise<void>;
  listWithPresence(input: {
    projectId: string;
    page: number;
    limit: number;
    viewerUserId?: string | null;
  }): Promise<AgentOverviewPage>;
  getCopiesForActor(input: {
    agentId: string;
    projectId: string;
    actorId: string;
  }): Promise<AgentCopy[]>;
  pushToCopiesForActor(input: {
    agentId: string;
    projectId: string;
    copyIds?: string[];
    actorId: string;
  }): Promise<agentQueriesModule.AgentPushToCopies>;
  syncFromSourceForActor(input: {
    agentId: string;
    projectId: string;
    actorId: string;
  }): Promise<{ ok: true }>;
  getAll(input: { projectId: string; viewerUserId?: string | null }): Promise<AgentOverview[]>;
  /**
   * The latest agent, or the one a `label` or `version` names; `id` also takes the
   * `id:label` and `id:3` shorthand. A label pointing nowhere is `agent_version_not_found`.
   */
  getById(
    input: {
      id: string;
      projectId: string;
      viewerUserId?: string | null;
    } & AgentVersionSelector,
  ): Promise<AgentOverview>;
  list(input: { projectId: string; page: number; limit: number }): Promise<AgentPage>;
  /**
   * Asked before a REST write, whose own permission only runs the project: in a closed personal
   * project the key must be able to see inside too (ADR-272).
   */
  authorizeContentWrite(input: { projectId: string; key: AgentRequestKey }): Promise<void>;
  /** `caller` authors version 1 and is recorded as the creator. */
  create(input: CreateAgentCommand & { caller?: AgentCaller }): Promise<AgentWithFields>;
  /** Appends a version authored by `caller`; the row stays the latest. */
  update(input: UpdateAgentCommand & { caller?: AgentCaller }): Promise<AgentWithFields>;
  /** A labelled agent needs `agents:deploy` of `caller`; with no caller it is refused. */
  archive(input: ArchiveAgentCommand & { caller?: AgentCaller }): Promise<Agent>;
  cascadeArchive(
    input: ArchiveAgentCommand & { caller?: AgentCaller },
  ): Promise<{ agent: Agent; archivedWorkflow: { id: string } | null }>;
  /** Newest first, with their authors and labels; empty for a connected agent. */
  listVersions(input: { projectId: string; agentId: string }): Promise<AgentVersions>;
  /** Points a deploy label at a version, creating the label when it is new. */
  assignLabel(input: AssignAgentLabelInput & { caller?: AgentCaller }): Promise<AgentLabel>;
  removeLabel(input: RemoveAgentLabelInput): Promise<void>;
  getCopies(input: { sourceAgentId: string; allowedProjectIds?: string[] }): Promise<AgentCopy[]>;
  getSourceOfCopy(input: { agentId: string; projectId: string }): Promise<Agent>;
  /** Writes the copy's row; workflow's `copyAgent` door copied a workflow agent's graph first. */
  createCopy(input: CopyAgentCommand): Promise<agentQueriesModule.AgentCopyCreated>;
  pushToCopies(input: {
    sourceAgentId: string;
    sourceProjectId: string;
    copyIds?: string[];
  }): Promise<{ pushedTo: number; selectedCopies: number }>;
  syncFromSource(input: { agentId: string; projectId: string }): Promise<{ ok: true }>;
  getHistory(input: { agentId: string; projectId: string }): Promise<AgentHistoryEntry[]>;
  ownersOf(
    agents: readonly { ownerUserId: string | null }[],
  ): Promise<Map<string, { userId: string; name: string | null }>>;
  getNamesByIds(input: {
    ids: string[];
    projectId: string;
  }): Promise<{ id: string; name: string }[]>;
  getReferenceStates(input: { ids: string[]; projectId: string }): Promise<AgentReferenceState[]>;
  getConnectedByNameAndEnvironment(input: {
    projectId: string;
    name: string;
    environment: string;
  }): Promise<Agent[]>;
  getConnectedByName(input: { projectId: string; name: string }): Promise<Agent[]>;
  /** Unarchived, recently seen connected agents in these projects, newest registration first. */
  findConnectedInProjects(input: { projectIds: string[] }): Promise<Agent[]>;
  /** The platform's own deep link to this agent's editor drawer. */
  platformUrl(input: { projectSlug: string; agentId: string; agentType: string }): string;
}

export const AgentApi = moduleApi<AgentApi>()("agent");

export type AgentWorkflowInput = { projectId: string; workflowId: string };
export type AgentWorkflowConfig = { id: string; config: Record<string, unknown> };
export type UpdateAgentWorkflowConfigInput = AgentWorkflowInput & AgentWorkflowConfig;
