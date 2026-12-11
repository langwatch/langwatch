/** "Talk to it": gate, authorize and run main's voice-session handlers (voice-agents-v1). */
import type { AgentApi } from "@langwatch/agent-contract";
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import { ProjectPermissionDeniedError } from "@langwatch/authorization";
import { type AuthzApi } from "@langwatch/authz-contract";
import { type FeatureFlagApi, VOICE_AGENTS_FLAG_KEY } from "@langwatch/feature-flag-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import { HandledError } from "@langwatch/handled-error";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import type {
  VoiceRecordingStream,
  VoiceRunAudioRequest,
  VoiceRunRecordingStream,
  VoiceSessionAudioRequest,
  VoiceSessionFinishRequest,
  VoiceSessionFinishResult,
  VoiceSessionMintRequest,
  VoiceSessionMintResult,
  VoiceSessionTokenPayload,
  SimulationService,
} from "@langwatch/scenario-contract";
import {
  voiceCallMaxSeconds,
  VoiceAgentsGateDisabledError,
  VoiceRecordingKeyMissingError,
  VoiceRecordingUnavailableError,
  VoiceSessionInvalidError,
} from "@langwatch/scenario-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import type { VoiceRecordingChannel } from "../../../channels/voice-recording.channel.ts";
import { createVoiceTransportRegistry } from "../../../channels/voice-transport.channels.ts";
import { twilioBasicAuthHeader } from "../../../rules/twilio-auth.rules.ts";
import { scenarioRunIdForConversation } from "../../../rules/voice-call-record.rules.ts";
import { voicePermissionsFor } from "../../../rules/voice-permissions.rules.ts";
import {
  signVoiceSessionToken,
  verifyVoiceSessionToken,
} from "../../../rules/voice-session-token.rules.ts";
import type { ScenarioCreationCapService } from "../../../services/scenario-creation-cap.service.ts";
import type { ScenarioService } from "../../../services/scenario.service.ts";
import { VoiceCallRunService } from "./voice-call-run.service.ts";
import { VoiceCallTraceService } from "./voice-call-trace.service.ts";
import { VoiceCallService, type VoiceSessionInfrastructure } from "./voice-call.service.ts";
import { VoiceSessionInfrastructureService } from "./voice-session-infrastructure.service.ts";
import {
  WholeCallAudioService,
  type WholeCallAudioInfrastructure,
} from "./whole-call-audio.service.ts";

const logger = createLogger("langwatch:voice:session-service");

function asRecordingKeyMissing(error: unknown): never {
  if (HandledError.isHandled(error) && error.code === "voice_key_missing") {
    throw new VoiceRecordingKeyMissingError();
  }
  throw error;
}

type VoicePermission = "scenarios:create" | "scenarios:view" | "evaluations:manage";

/** Main signed with CREDENTIALS_SECRET, else NEXTAUTH_SECRET; neither leaves every call refused. */
function getSigningSecret(secret: string | undefined): string {
  if (!secret) throw new Error("Voice sessions need CREDENTIALS_SECRET or NEXTAUTH_SECRET");
  return secret;
}

type VoiceSessionOptions = {
  infrastructure: VoiceSessionInfrastructure;
  authz: Pick<AuthzApi, "hasPermission">;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  recordings: VoiceRecordingChannel;
  wholeCallAudio: WholeCallAudioInfrastructure;
  /** Whether an archived or deleted trace is part of the run, and so of its recording. */
  hasRemovedTrace: (input: { projectId: string; scenarioRunId: string }) => Promise<boolean>;
  auditLog: Pick<AuditLogApi, "record">;
  twilioCredentials: {
    getForProject(input: { projectId: string }): Promise<{ accountSid: string; authToken: string }>;
  };
  verifyToken: (input: { token: string; now: number }) => VoiceSessionTokenPayload;
  maxDurationSeconds: number;
  /** Asks the run cap without counting: a scenario call is counted when its run is written. */
  askRunCap: (input: { projectId: string }) => Promise<void>;
};

export class VoiceSessionService {
  static create(options: VoiceSessionOptions): VoiceSessionService {
    return new VoiceSessionService(options);
  }

  /** Composes the service from scenario's own services and its peers' operations. */
  static compose(input: {
    peers: {
      agents: AgentApi;
      auditLog: AuditLogApi;
      authz: AuthzApi;
      featureFlags: FeatureFlagApi;
      gateway: GatewayApi;
      modelProviders: ModelProviderApi;
      traces: TraceApi;
    };
    scenarios: ScenarioService;
    simulations: SimulationService;
    runCap: Pick<ScenarioCreationCapService, "assertCountedRunAllowed" | "assertRunAllowed">;
    signingSecret: string | undefined;
    voicePublicBaseUrl: string | undefined;
    voiceCallMaxSeconds: string | undefined;
    /** The dev loopback switch: a voicesim signed URL passes only with it on. */
    allowLoopbackVoiceProviders: boolean;
    recordings: VoiceRecordingChannel;
  }): VoiceSessionService {
    const { peers, signingSecret } = input;
    const { infrastructure } = VoiceSessionInfrastructureService.create({
      agentService: {
        getById: (agent) => peers.agents.getById(agent),
        createVoiceAgent: (agent) => peers.agents.createVoiceAgent(agent),
        hasVoiceAgentForExternalId: (agent) => peers.agents.hasVoiceAgentForExternalId(agent),
      },
      scenarioService: { getById: (scenario) => input.scenarios.getById(scenario) },
      elevenLabsCredentials: {
        async readForProject({ projectId }) {
          const rows = await peers.modelProviders.findAllAccessibleForProject({ projectId });
          const row = rows.find((r) => r.provider === "elevenlabs" && r.enabled);
          if (!row?.id) return { found: false };
          try {
            const credential = await peers.gateway.getElevenLabsApiCredential({
              modelProviderId: row.id,
            });
            return { found: true, credential };
          } catch (error) {
            if (HandledError.isHandled(error) && error.code === "voice_key_missing") {
              return { found: false };
            }
            throw error;
          }
        },
      },
      simulations: input.simulations,
      recordCallTraces: VoiceCallTraceService.create({
        traces: { recordSpan: (span) => peers.traces.recordSpan(span) },
      }).recordCallTraces,
      writeCallRun: VoiceCallRunService.create({
        agents: {
          findById: async (agent) => ((await peers.agents.exists(agent)) ? { id: agent.id } : null),
        },
        simulations: input.simulations,
      }).writeCallRun,
      assertRunAllowed: (run) => input.runCap.assertCountedRunAllowed(run),
      signSessionToken: (payload) =>
        signVoiceSessionToken({ payload, secret: getSigningSecret(signingSecret) }),
      registry: createVoiceTransportRegistry({
        voicePublicBaseUrl: input.voicePublicBaseUrl,
        allowLoopbackVoiceProviders: input.allowLoopbackVoiceProviders,
      }),
    });

    return VoiceSessionService.create({
      infrastructure,
      askRunCap: (run) => input.runCap.assertRunAllowed(run),
      authz: peers.authz,
      featureFlags: peers.featureFlags,
      recordings: input.recordings,
      wholeCallAudio: WholeCallAudioService.infrastructureFrom({
        simulations: input.simulations,
        traces: peers.traces,
        authz: peers.authz,
      }),
      hasRemovedTrace: (run) => input.simulations.hasRemovedTrace(run),
      auditLog: peers.auditLog,
      twilioCredentials: {
        async getForProject({ projectId }) {
          const rows = await peers.modelProviders.findAllAccessibleForProject({ projectId });
          const row = rows.find((r) => r.provider === "twilio" && r.enabled);
          if (!row?.id) throw new VoiceRecordingKeyMissingError();
          return peers.gateway
            .getTwilioCredential({ modelProviderId: row.id })
            .catch(asRecordingKeyMissing);
        },
      },
      verifyToken: ({ token, now }) =>
        verifyVoiceSessionToken({ token, now, secret: getSigningSecret(signingSecret) }),
      maxDurationSeconds: voiceCallMaxSeconds({
        VOICE_CALL_MAX_SECONDS: input.voiceCallMaxSeconds,
      }),
    });
  }

  private constructor(private readonly options: VoiceSessionOptions) {}

  async mint(input: VoiceSessionMintRequest): Promise<VoiceSessionMintResult> {
    await this.#assertEnabled(input.projectId);
    await this.#requirePermissions({
      userId: input.userId,
      projectId: input.projectId,
      permissions: voicePermissionsFor({ createsAgent: !input.agentRowId }),
    });
    // Only asks: the run is counted when the call finishes and its run is written.
    if (input.scenarioId) await this.options.askRunCap({ projectId: input.projectId });

    return VoiceCallService.create(this.options.infrastructure).mint({
      projectId: input.projectId,
      transport: input.transport,
      agentId: input.agentId,
      ...(input.agentRowId ? { agentRowId: input.agentRowId } : {}),
      maxDurationSeconds: this.options.maxDurationSeconds,
    });
  }

  /** The token is verified before the permission probe, which it sizes (#8021 AC2). */
  async finish(input: VoiceSessionFinishRequest): Promise<VoiceSessionFinishResult> {
    await this.#assertEnabled(input.projectId);
    const token = this.options.verifyToken({
      token: input.sessionToken,
      now: this.options.infrastructure.now(),
    });
    if (token.projectId !== input.projectId) throw new VoiceSessionInvalidError();
    await this.#requirePermissions({
      userId: input.userId,
      projectId: input.projectId,
      permissions: voicePermissionsFor({ createsAgent: !token.agentId }),
    });

    return VoiceCallService.create(this.options.infrastructure).finish({
      token,
      projectId: input.projectId,
      transcript: input.transcript,
      startedAt: input.startedAt,
      endedAt: input.endedAt,
      // The cutoff marker is derived from the span against the maximum the mint handed out.
      maxCallSeconds: this.options.maxDurationSeconds,
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
      ...(input.scenarioId === undefined ? {} : { scenarioId: input.scenarioId }),
      reporter: { type: "user", id: input.userId },
    });
  }

  async streamSessionAudio(input: VoiceSessionAudioRequest): Promise<VoiceRecordingStream> {
    await this.#assertEnabled(input.projectId);
    await this.#requirePermissions({
      userId: input.userId,
      projectId: input.projectId,
      permissions: ["scenarios:view"],
    });
    await this.#assertRecordingShown({
      projectId: input.projectId,
      scenarioRunId: scenarioRunIdForConversation(input.conversationId),
    });
    const credential = await VoiceCallService.create(
      this.options.infrastructure,
    ).authorizeRecordingPlayback({
      projectId: input.projectId,
      conversationId: input.conversationId,
    });
    return this.#relay({
      url: `${credential.baseUrl}/v1/convai/conversations/${encodeURIComponent(input.conversationId)}/audio`,
      headers: { "xi-api-key": credential.apiKey },
      mediaType: "audio/mpeg",
      signal: input.signal,
    });
  }

  /** Main's run-audio door: the handle comes from the run's own spans, the authorization. */
  async streamRunAudio(input: VoiceRunAudioRequest): Promise<VoiceRunRecordingStream> {
    await this.#assertEnabled(input.projectId);
    await this.#requirePermissions({
      userId: input.userId,
      projectId: input.projectId,
      permissions: ["scenarios:view"],
    });
    await this.#assertRecordingShown(input);
    const handle = await WholeCallAudioService.create(this.options.wholeCallAudio).getHandle({
      projectId: input.projectId,
      scenarioRunId: input.scenarioRunId,
    });
    this.#auditRecordingAccess({ ...input, transport: handle.kind });

    if (handle.kind === "elevenlabs") {
      const credential = await this.options.infrastructure
        .getCredential({ projectId: input.projectId, transport: "elevenlabs_convai" })
        .catch(asRecordingKeyMissing);
      if (credential.kind !== "elevenlabs") throw new VoiceRecordingKeyMissingError();
      return this.#relay({
        url: `${credential.baseUrl}/v1/convai/conversations/${encodeURIComponent(handle.conversationId)}/audio`,
        headers: { "xi-api-key": credential.apiKey },
        mediaType: "audio/mpeg",
        signal: input.signal,
      });
    }

    const credential = await this.options.twilioCredentials.getForProject(input);
    const url = await this.options.recordings.getTwilioRecordingWavUrl({
      credential,
      callSid: handle.callSid,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    return this.#relay({
      url,
      headers: { authorization: twilioBasicAuthHeader(credential) },
      mediaType: "audio/wav",
      signal: input.signal,
    });
  }

  /** One recording holds the whole call, so one removed exchange shuts all of it (ADR-217). */
  async #assertRecordingShown({
    projectId,
    scenarioRunId,
  }: {
    projectId: string;
    scenarioRunId: string;
  }): Promise<void> {
    if (await this.options.hasRemovedTrace({ projectId, scenarioRunId })) {
      throw new VoiceRecordingUnavailableError();
    }
  }

  async #relay<M extends VoiceRunRecordingStream["mediaType"]>(input: {
    url: string;
    headers: Record<string, string>;
    mediaType: M;
    signal: AbortSignal | undefined;
  }): Promise<{ stream: ReadableStream<Uint8Array>; mediaType: M }> {
    const stream = await this.options.recordings.open({
      url: input.url,
      headers: input.headers,
      mediaType: input.mediaType,
      ...(input.signal ? { signal: input.signal } : {}),
    });

    return { stream, mediaType: input.mediaType };
  }

  /** Recording access is PII: audited once authorized, fire-and-forget as main did. */
  #auditRecordingAccess(input: {
    userId: string;
    projectId: string;
    scenarioRunId: string;
    transport: string;
  }): void {
    void this.options.auditLog
      .record({
        action: "voice.recording.accessed",
        userId: input.userId,
        projectId: input.projectId,
        args: { scenarioRunId: input.scenarioRunId, transport: input.transport },
      })
      .catch((err: unknown) =>
        logger.error({ err, projectId: input.projectId }, "Failed to audit recording access"),
      );
  }

  /** A project without the flag reads as if the door did not exist (AC29). */
  async #assertEnabled(projectId: string): Promise<void> {
    const enabled = await this.options.featureFlags.isEnabled(VOICE_AGENTS_FLAG_KEY, {
      kind: "project",
      projectId,
    });
    if (!enabled) throw new VoiceAgentsGateDisabledError();
  }

  async #requirePermissions(input: {
    userId: string;
    projectId: string;
    permissions: readonly VoicePermission[];
  }): Promise<void> {
    for (const permission of input.permissions) {
      const allowed = await this.options.authz.hasPermission({
        userId: input.userId,
        permission,
        projectId: input.projectId,
      });
      if (!allowed) throw new ProjectPermissionDeniedError(permission);
    }
  }
}
