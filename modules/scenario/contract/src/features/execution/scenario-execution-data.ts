import { agentHooksSchema, CONNECTOR_BLOCK_LANGUAGES } from "@langwatch/agent-contract";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { FieldMappingSchema } from "../../resolve-field-mappings.ts";
import { runParameterValuesSchema } from "../../scenario.parameters.ts";
import { redTeamConfigSchema, redTeamRunReportSchema, scenarioKindSchema } from "../../scenario.ts";
import { callerVoiceConfigSchema } from "../../voice/caller-voice.config.ts";
import { traceQuietPeriodMsSchema, traceWaitTimeoutMsSchema } from "../run/run-trace-wait.ts";
import { scenarioRunHooksSchema } from "./scenario-hooks.ts";

// ============================================================================
// Field Mapping Types
// (defined first so adapter schemas can reference them)
// ============================================================================

// FieldMappingSchema lives in the scenario contract: it is the one thing here that
// the suite schema and the studio DSL also need, and keeping it out means this
// module has no importers outside the child's own code.

// ============================================================================
// Adapter Data Types (Zod schemas for data contracts)
// ============================================================================

/**
 * Pre-fetched prompt configuration data for serialized execution.
 * Contains all data needed to execute prompt-based scenarios without DB access.
 */
const PromptConfigDataSchemaDefinition = z.object({
  type: z.literal("prompt"),
  promptId: z.string(),
  systemPrompt: z.string(),
  messages: z.array(
    z.object({
      role: z.enum(["user", "assistant"]),
      content: z.string(),
    }),
  ),
  /**
   * The prompt's declared input variables (#6590): without these the adapter can't bind a
   * template's `{{question}}`, and it rendered as an empty string instead. Defaulted so a
   * job queued by an older worker still parses.
   */
  inputs: z
    .array(
      z.object({
        identifier: z.string(),
        type: z.string(),
      }),
    )
    .default([]),
  /**
   * Explicit bindings from the suite target for this prompt. Declared inputs
   * these leave out are matched to a scenario source by name.
   */
  scenarioMappings: z.record(z.string(), FieldMappingSchema).optional(),
  /** Model configured on prompt (if any). Used for model selection logic. */
  model: z.string().optional(),
  temperature: z.number().optional(),
  maxTokens: z.number().optional(),
});
export interface PromptConfigDataSchema extends Named<typeof PromptConfigDataSchemaDefinition> {}
export const PromptConfigDataSchema: PromptConfigDataSchema = PromptConfigDataSchemaDefinition;
export type PromptConfigData = z.infer<typeof PromptConfigDataSchema>;

/**
 * Authentication configuration schemas using discriminated union.
 * Each auth type has its required fields enforced by the schema.
 */
const AuthConfigNoneSchemaDefinition = z.object({
  type: z.literal("none"),
});
export interface AuthConfigNoneSchema extends Named<typeof AuthConfigNoneSchemaDefinition> {}
export const AuthConfigNoneSchema: AuthConfigNoneSchema = AuthConfigNoneSchemaDefinition;

const AuthConfigBearerSchemaDefinition = z.object({
  type: z.literal("bearer"),
  token: z.string(),
});
export interface AuthConfigBearerSchema extends Named<typeof AuthConfigBearerSchemaDefinition> {}
export const AuthConfigBearerSchema: AuthConfigBearerSchema = AuthConfigBearerSchemaDefinition;

const AuthConfigApiKeySchemaDefinition = z.object({
  type: z.literal("api_key"),
  header: z.string(),
  value: z.string(),
});
export interface AuthConfigApiKeySchema extends Named<typeof AuthConfigApiKeySchemaDefinition> {}
export const AuthConfigApiKeySchema: AuthConfigApiKeySchema = AuthConfigApiKeySchemaDefinition;

const AuthConfigBasicSchemaDefinition = z.object({
  type: z.literal("basic"),
  username: z.string(),
  password: z.string().optional(),
});
export interface AuthConfigBasicSchema extends Named<typeof AuthConfigBasicSchemaDefinition> {}
export const AuthConfigBasicSchema: AuthConfigBasicSchema = AuthConfigBasicSchemaDefinition;

const AuthConfigSchemaDefinition = z.discriminatedUnion("type", [
  AuthConfigNoneSchema,
  AuthConfigBearerSchema,
  AuthConfigApiKeySchema,
  AuthConfigBasicSchema,
]);
export interface AuthConfigSchema extends Named<typeof AuthConfigSchemaDefinition> {}
export const AuthConfigSchema: AuthConfigSchema = AuthConfigSchemaDefinition;
export type AuthConfig = z.infer<typeof AuthConfigSchema>;

/**
 * Pre-fetched HTTP agent configuration for serialized execution.
 * Contains all data needed to execute HTTP-based scenarios without DB access.
 */
const HttpAgentDataSchemaDefinition = z.object({
  type: z.literal("http"),
  agentId: z.string(),
  url: z.string(),
  method: z.string(),
  headers: z.array(
    z.object({
      key: z.string(),
      value: z.string(),
    }),
  ),
  auth: AuthConfigSchema.optional(),
  bodyTemplate: z.string().optional(),
  outputPath: z.string().optional(),
  /**
   * JSONPath of the value the endpoint returns for the conversation. What it
   * matches is held per thread and rendered as `{{ session }}` on the next
   * turn of the same thread.
   */
  sessionPath: z.string().optional(),
  /** Maps agent input field identifiers to scenario data sources or static values. */
  scenarioMappings: z.record(z.string(), FieldMappingSchema).optional(),
  /**
   * The project's decrypted secrets, so `{{ secrets.NAME }}` resolves in the url, the
   * header values and the auth fields. Defaulted so a job queued before secrets reached
   * http targets still parses.
   */
  secrets: z.record(z.string(), z.string()).default({}),
});
export interface HttpAgentDataSchema extends Named<typeof HttpAgentDataSchemaDefinition> {}
export const HttpAgentDataSchema: HttpAgentDataSchema = HttpAgentDataSchemaDefinition;
export type HttpAgentData = z.infer<typeof HttpAgentDataSchema>;

/**
 * Pre-fetched code agent configuration: `code` is Python source, and inputs/outputs
 * define the data shape expected by the code execution engine (langwatch_nlp).
 */
const CodeAgentDataSchemaDefinition = z.object({
  type: z.literal("code"),
  agentId: z.string(),
  code: z.string(),
  inputs: z.array(
    z.object({
      identifier: z.string(),
      type: z.string(),
    }),
  ),
  outputs: z.array(
    z.object({
      identifier: z.string(),
      type: z.string(),
    }),
  ),
  /** Maps agent input field identifiers to scenario data sources or static values. */
  scenarioMappings: z.record(z.string(), FieldMappingSchema).optional(),
  /** Which output field to use as the scenario result. When unset, uses the first output. */
  scenarioOutputField: z.string().optional(),
  /**
   * Project secrets exposed to the Python code as the `secrets.NAME` namespace.
   * Pre-fetched so the worker-thread adapter runs without DB access. Mirrors
   * Workflow Studio preparation for in-app execution.
   */
  secrets: z.record(z.string(), z.string()).default({}),
  /**
   * The run's own LangWatch credential, minted once, reaching only the
   * project's agent cache and self-expiring, so the sandbox never sees the
   * project key. Absent when minting failed, leaving each turn on its own.
   */
  sandboxApiKey: z.string().optional(),
  /** Wall-clock budget (ms) for agent Python, clamped to engine ceiling if
   * exceeding operator's limit.
   */
  timeoutMs: z.number().int().positive().optional(),
});
export interface CodeAgentDataSchema extends Named<typeof CodeAgentDataSchemaDefinition> {}
export const CodeAgentDataSchema: CodeAgentDataSchema = CodeAgentDataSchemaDefinition;
export type CodeAgentData = z.infer<typeof CodeAgentDataSchema>;

/**
 * Delegated to the langwatch_nlp service's /studio/execute_sync endpoint using an
 * execute_flow event — identical to code agents but with the user's own workflow DSL
 * (rather than a synthesized entry→code→end workflow).
 */
const WorkflowAgentDataSchemaDefinition = z.object({
  type: z.literal("workflow"),
  agentId: z.string(),
  workflowId: z.string(),
  /** The published workflow DSL (from WorkflowVersion.dsl). Opaque to the adapter. */
  workflow: z.record(z.string(), z.unknown()),
  /** Ordered declared entry-node inputs used for mapping resolution + fallback. */
  inputs: z.array(
    z.object({
      identifier: z.string(),
      type: z.string(),
    }),
  ),
  /** Ordered end-node outputs used for default/fallback output extraction. */
  outputs: z.array(
    z.object({
      identifier: z.string(),
      type: z.string(),
    }),
  ),
  /** Maps agent input field identifiers to scenario data sources or static values. */
  scenarioMappings: z.record(z.string(), FieldMappingSchema).optional(),
  /** Which output field to use as the scenario result. When unset, uses the first output. */
  scenarioOutputField: z.string().optional(),
  /**
   * Project secrets merged into the workflow DSL before execution. This keeps
   * `secrets.NAME` aligned with Workflow Studio preparation.
   */
  secrets: z.record(z.string(), z.string()).default({}),
});
export interface WorkflowAgentDataSchema extends Named<typeof WorkflowAgentDataSchemaDefinition> {}
export const WorkflowAgentDataSchema: WorkflowAgentDataSchema = WorkflowAgentDataSchemaDefinition;
export type WorkflowAgentData = z.infer<typeof WorkflowAgentDataSchema>;

/**
 * Pre-fetched connected agent configuration. The child reaches the agent through the relay
 * route with the project key, so it only needs the agent id, platform address, and per-call
 * budget; declared parameters travel with the job as their declared type.
 */
const ConnectedAgentDataSchemaDefinition = z.object({
  type: z.literal("connected"),
  agentId: z.string(),
  /** The platform's own address, the origin the relay route is posted to. */
  endpoint: z.string(),
  /** Per-call budget in milliseconds, already capped by the platform. */
  timeoutMs: z.number().int().positive(),
  /** The scenario hooks the agent declared; absent means none (ADR-180). */
  hooks: agentHooksSchema.optional(),
});
export interface ConnectedAgentDataSchema extends Named<
  typeof ConnectedAgentDataSchemaDefinition
> {}
export const ConnectedAgentDataSchema: ConnectedAgentDataSchema =
  ConnectedAgentDataSchemaDefinition;
export type ConnectedAgentData = z.infer<typeof ConnectedAgentDataSchema>;

/** One block of a connector agent, as the child posts it to the code runner (ADR-194). */
const ConnectorBlockDataSchemaDefinition = z.object({
  language: z.enum(CONNECTOR_BLOCK_LANGUAGES),
  code: z.string(),
});
export interface ConnectorBlockDataSchema extends Named<
  typeof ConnectorBlockDataSchemaDefinition
> {}
export const ConnectorBlockDataSchema: ConnectorBlockDataSchema =
  ConnectorBlockDataSchemaDefinition;
export type ConnectorBlockData = z.infer<typeof ConnectorBlockDataSchema>;

/**
 * Pre-fetched Scenario Connector agent (ADR-194): its blocks, and only the secrets it names.
 * Every block runs in the code runner; the child never evaluates one.
 */
const ConnectorAgentDataSchemaDefinition = z.object({
  type: z.literal("connector"),
  agentId: z.string(),
  call: ConnectorBlockDataSchema,
  setup: ConnectorBlockDataSchema.optional(),
  teardown: ConnectorBlockDataSchema.optional(),
  /** The values of the secrets the agent names; no other secret travels to its blocks. */
  secrets: z.record(z.string(), z.string()).default({}),
  /** The call block's budget per turn, in milliseconds, already capped by the platform. */
  timeoutMs: z.number().int().positive(),
  /** Why no block may run (release off, missing secret); each fails with it. */
  refusal: z.string().optional(),
});
export interface ConnectorAgentDataSchema extends Named<
  typeof ConnectorAgentDataSchemaDefinition
> {}
export const ConnectorAgentDataSchema: ConnectorAgentDataSchema =
  ConnectorAgentDataSchemaDefinition;
export type ConnectorAgentData = z.infer<typeof ConnectorAgentDataSchema>;

// Voice run carries transport, agent id, and provider credential (never stored on agent).
// When project lacks a key, child fails with a named reason instead of an empty credential.
const ElevenLabsVoiceTargetSchemaDefinition = z.object({
  transport: z.literal("elevenlabs_convai"),
  agentId: z.string(),
  credential: z
    .object({
      kind: z.literal("elevenlabs"),
      apiKey: z.string(),
      baseUrl: z.string(),
    })
    .nullable(),
});
export interface ElevenLabsVoiceTargetSchema extends Named<
  typeof ElevenLabsVoiceTargetSchemaDefinition
> {}
export const ElevenLabsVoiceTargetSchema: ElevenLabsVoiceTargetSchema =
  ElevenLabsVoiceTargetSchemaDefinition;
const PhoneVoiceTargetSchemaDefinition = z.object({
  transport: z.literal("phone"),
  agentId: z.string(),
  credential: z
    .object({
      kind: z.literal("twilio"),
      accountSid: z.string(),
      authToken: z.string(),
      fromNumber: z.string(),
    })
    .nullable(),
  /**
   * Which way the call goes: "inbound" opens the run with the agent's own
   * turn (it greets on connect); "outbound" (default) opens with the caller.
   * Defaulted so a job queued before this field existed still parses.
   */
  callDirection: z.enum(["inbound", "outbound"]).default("outbound"),
});
export interface PhoneVoiceTargetSchema extends Named<typeof PhoneVoiceTargetSchemaDefinition> {}
export const PhoneVoiceTargetSchema: PhoneVoiceTargetSchema = PhoneVoiceTargetSchemaDefinition;
const VoiceTargetSchemaDefinition = z.discriminatedUnion("transport", [
  ElevenLabsVoiceTargetSchema,
  PhoneVoiceTargetSchema,
]);
export interface VoiceTargetSchema extends Named<typeof VoiceTargetSchemaDefinition> {}
export const VoiceTargetSchema: VoiceTargetSchema = VoiceTargetSchemaDefinition;
export type VoiceTarget = z.infer<typeof VoiceTargetSchema>;

/** Pre-fetched voice agent configuration for serialized execution. */
const VoiceAgentDataSchemaDefinition = z.object({
  type: z.literal("voice"),
  agentId: z.string(),
  voiceTarget: VoiceTargetSchema,
  // OpenAI env for caller's TTS and transcription; merged for voice targets only.
  // Empty when no key, surfaces as named failure. Defaulted for backward compatibility.

  callerEnv: z.record(z.string(), z.string()).default({}),
  /**
   * The whole-call budget in seconds (VOICE_CALL_MAX_SECONDS): the transport clamps a
   * single turn's wait to it, and the child arms a timer that ends the call at it so the
   * judge still runs on what was said. Defaulted so a job queued before the limit existed.
   */
  maxCallSeconds: z.number().int().positive().default(300),
});
export interface VoiceAgentDataSchema extends Named<typeof VoiceAgentDataSchemaDefinition> {}
export const VoiceAgentDataSchema: VoiceAgentDataSchema = VoiceAgentDataSchemaDefinition;
export type VoiceAgentData = z.infer<typeof VoiceAgentDataSchema>;

/** Union type for all supported target adapter data */
const TargetAdapterDataSchemaDefinition = z.discriminatedUnion("type", [
  PromptConfigDataSchema,
  HttpAgentDataSchema,
  CodeAgentDataSchema,
  WorkflowAgentDataSchema,
  ConnectedAgentDataSchema,
  VoiceAgentDataSchema,
  ConnectorAgentDataSchema,
]);
export interface TargetAdapterDataSchema extends Named<typeof TargetAdapterDataSchemaDefinition> {}
export const TargetAdapterDataSchema: TargetAdapterDataSchema = TargetAdapterDataSchemaDefinition;
export type TargetAdapterData = z.infer<typeof TargetAdapterDataSchema>;

// ============================================================================
// LiteLLM Types
// ============================================================================

/**
 * Params from `prepareLitellmParams`. `api_key` is optional because Bedrock
 * (AWS access keys) and Vertex (service account credentials) authenticate
 * through their own fields, which ride the catchall.
 */
const LiteLLMParamsSchemaDefinition = z
  .object({
    api_key: z.string().optional(),
    model: z.string(),
  })
  .catchall(z.string());
export interface LiteLLMParamsSchema extends Named<typeof LiteLLMParamsSchemaDefinition> {}
export const LiteLLMParamsSchema: LiteLLMParamsSchema = LiteLLMParamsSchemaDefinition;
export type LiteLLMParams = z.infer<typeof LiteLLMParamsSchema>;

// ============================================================================
// Segregated Interfaces (ISP) - Zod schemas for serializable contracts
// ============================================================================

/** Scenario definition - what to test */
const ScenarioConfigSchemaDefinition = z.object({
  id: z.string(),
  name: z.string(),
  situation: z.string(),
  criteria: z.array(z.string()),
  labels: z.array(z.string()),
  maxTurns: z.number().int().optional(),
  minTurns: z.number().int().optional(),
  /** Absent on a job queued before red team runs existed, which reads as "standard". */
  kind: scenarioKindSchema.optional(),
  /** The attack a red_team run plays; absent when the stored config was missing or unreadable. */
  redTeam: redTeamConfigSchema.optional(),
});
export interface ScenarioConfigSchema extends Named<typeof ScenarioConfigSchemaDefinition> {}
export const ScenarioConfigSchema: ScenarioConfigSchema = ScenarioConfigSchemaDefinition;
export type ScenarioConfig = z.infer<typeof ScenarioConfigSchema>;

/** Execution context - grouping and correlation */
const ExecutionContextSchemaDefinition = z.object({
  projectId: z.string(),
  scenarioId: z.string(),
  setId: z.string(),
  batchRunId: z.string(),
  /** Pre-assigned scenario run ID passed through to the SDK to prevent duplicate entries.
   *  Optional during validation prefetch; required at execution time. */
  scenarioRunId: z.string().optional(),
});
export interface ExecutionContextSchema extends Named<typeof ExecutionContextSchemaDefinition> {}
export const ExecutionContextSchema: ExecutionContextSchema = ExecutionContextSchemaDefinition;
export type ExecutionContext = z.infer<typeof ExecutionContextSchema>;

/**
 * Where a child posts a code or workflow turn: straight to the one engine (self-hosted), or to
 * the control plane's relay with the project key (per-project engines). The parent chooses.
 */
const ExecuteSyncRouteSchemaDefinition = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("direct"), nlpServiceUrl: z.string() }),
  z.object({ mode: z.literal("relay"), relayBaseUrl: z.string() }),
]);
export interface ExecuteSyncRouteSchema extends Named<typeof ExecuteSyncRouteSchemaDefinition> {}
export const ExecuteSyncRouteSchema: ExecuteSyncRouteSchema = ExecuteSyncRouteSchemaDefinition;
export type ExecuteSyncRoute = z.infer<typeof ExecuteSyncRouteSchema>;

/** Model configuration - LLM settings */
const ModelConfigSchemaDefinition = z.object({
  defaultModel: z.string(),
  defaultParams: LiteLLMParamsSchema,
  nlpServiceUrl: z.string(),
});
export interface ModelConfigSchema extends Named<typeof ModelConfigSchemaDefinition> {}
export const ModelConfigSchema: ModelConfigSchema = ModelConfigSchemaDefinition;
export type ModelConfig = z.infer<typeof ModelConfigSchema>;

/** Telemetry configuration - where to send traces */
const TelemetryConfigSchemaDefinition = z.object({
  endpoint: z.string(),
  apiKey: z.string(),
});
export interface TelemetryConfigSchema extends Named<typeof TelemetryConfigSchemaDefinition> {}
export const TelemetryConfigSchema: TelemetryConfigSchema = TelemetryConfigSchemaDefinition;
export type TelemetryConfig = z.infer<typeof TelemetryConfigSchema>;

/** Target configuration - what to test against */
const TargetConfigSchemaDefinition = z.object({
  type: z.enum(["prompt", "http", "code", "workflow", "connected", "voice", "connector"]),
  referenceId: z.string(),
  /** A suite prompt target's field mappings, pinned when the suite queued the run. */
  scenarioMappings: z.record(z.string(), FieldMappingSchema).optional(),
});
export interface TargetConfigSchema extends Named<typeof TargetConfigSchemaDefinition> {}
export const TargetConfigSchema: TargetConfigSchema = TargetConfigSchemaDefinition;
export type TargetConfig = z.infer<typeof TargetConfigSchema>;

/** A suite plan's model and judge trace wait picks for a run it queued; they beat the case's. */
const runPlanModelsSchemaDefinition = z.object({
  simulatorModel: z.string().optional(),
  judgeModel: z.string().optional(),
  /** A prompt target's model for this run, over the prompt's own; other targets ignore it. */
  targetModel: z.string().optional(),
  traceQuietPeriodMs: traceQuietPeriodMsSchema.optional(),
  traceWaitTimeoutMs: traceWaitTimeoutMsSchema.optional(),
});
export interface RunPlanModelsSchema extends Named<typeof runPlanModelsSchemaDefinition> {}
export const runPlanModelsSchema: RunPlanModelsSchema = runPlanModelsSchemaDefinition;
export type RunPlanModels = z.infer<typeof runPlanModelsSchema>;

// ============================================================================
// Result Types
// ============================================================================

/**
 * The connected agent instance that answered a run: the runner writes it on its stdout
 * result line, so the parent validates it against this schema — a line carrying no label,
 * or a label that isn't text, is not an instance.
 */
const ScenarioAgentInstanceSchemaDefinition = z.object({
  hostname: z.string(),
  label: z.string().nullable(),
});
export interface ScenarioAgentInstanceSchema extends Named<
  typeof ScenarioAgentInstanceSchemaDefinition
> {}
export const ScenarioAgentInstanceSchema: ScenarioAgentInstanceSchema =
  ScenarioAgentInstanceSchemaDefinition;
export type ScenarioAgentInstance = z.infer<typeof ScenarioAgentInstanceSchema>;

/** Result of scenario execution */
const ScenarioExecutionResultSchemaDefinition = z.object({
  success: z.boolean(),
  runId: z.string().optional(),
  reasoning: z.string().optional(),
  error: z.string().optional(),
  /** When true, the job was cancelled by user (not a crash/error). */
  cancelled: z.boolean().optional(),
  /** The connected agent instance that answered the run, when one did. */
  agentInstance: ScenarioAgentInstanceSchema.optional(),
  /** A voice run LangWatch ended at VOICE_CALL_MAX_SECONDS (AC28). */
  isCutAtLimit: z.boolean().optional(),
  /** The setup and teardown hooks the run called, when the agent declared any (ADR-180). */
  hooks: scenarioRunHooksSchema.optional(),
  /** A red team run's outcome and per-turn scores; absent for a standard run. */
  redTeam: redTeamRunReportSchema.optional(),
});
export interface ScenarioExecutionResultSchema extends Named<
  typeof ScenarioExecutionResultSchemaDefinition
> {}
export const ScenarioExecutionResultSchema: ScenarioExecutionResultSchema =
  ScenarioExecutionResultSchemaDefinition;
export type ScenarioExecutionResult = z.infer<typeof ScenarioExecutionResultSchema>;

// ============================================================================
// Child Process Types (for OTEL isolation)
// ============================================================================

/**
 * A run whose conversation is written down in advance. The user sends one
 * message, the agent answers, and the run succeeds when the answer arrives.
 */
const ScriptedRunSchemaDefinition = z.object({
  kind: z.literal("agent_test"),
  userMessage: z.string().min(1),
});
export interface ScriptedRunSchema extends Named<typeof ScriptedRunSchemaDefinition> {}
export const ScriptedRunSchema: ScriptedRunSchema = ScriptedRunSchemaDefinition;
export type ScriptedRun = z.infer<typeof ScriptedRunSchema>;

// Complete job data for child process: everything needed to run without DB access.
// Model params are optional per role (job/consumer may be on different builds);
// refinement ensures all roles get a model.

const ChildProcessJobDataSchemaDefinition = z
  .object({
    context: ExecutionContextSchema,
    scenario: ScenarioConfigSchema,
    /**
     * The values the run resolved for this scenario: the scenario's own text arrives
     * already rendered against them, and the target under test reads them as
     * `params.NAME`. Defaulted so a job queued before parameters existed still parses.
     */
    parameters: runParameterValuesSchema.default({}),
    /** Pre-generated scenario run ID so the SDK uses the same aggregate ID. */
    scenarioRunId: z.string().optional(),
    adapterData: TargetAdapterDataSchema,
    // Model params for prompt adapter only. Legacy fallback: pre-split this drove all
    // three roles.

    modelParams: LiteLLMParamsSchema.optional(),
    /**
     * Model params for the user-simulator agent. Resolved from the run-plan /
     * scenario override or the scenarios.user_simulator default. Absent only
     * on a pre-split payload, which falls back to `modelParams`.
     */
    simulatorModelParams: LiteLLMParamsSchema.optional(),
    /** Model params for the judge agent — same resolution and same pre-split
     *  fallback as the simulator, from the scenarios.judge default. */
    judgeModelParams: LiteLLMParamsSchema.optional(),
    nlpServiceUrl: z.string(),
    /** Absent on a job queued before the route existed: the child posts to `nlpServiceUrl`. */
    executeSyncRoute: ExecuteSyncRouteSchema.optional(),
    target: TargetConfigSchema,
    /**
     * Total time (ms) the judge waits at verdict for an http target's remote traces to
     * arrive and stabilize: the plan's, else the scenario's, else the project's measured
     * value. Absent for non-http targets and pre-budget jobs: the SDK's default applies.
     */
    traceWaitTimeoutMs: z.number().optional(),
    /** How long (ms) the span set must hold still before the judge reads it; same resolution. */
    traceQuietPeriodMs: z.number().optional(),
    /**
     * A fixed conversation for the run. Present on an agent test run only:
     * the user's messages are written down, no simulator plays the person and
     * no judge decides, so the run needs no model at all.
     */
    script: ScriptedRunSchema.optional(),
    /**
     * The simulated caller's voice, interrupt probability and effects — carried from
     * the scenario for a voice target only. The child builds the voice user simulator
     * from it. Absent for non-voice runs and for a job queued before it existed.
     */
    callerVoice: callerVoiceConfigSchema.optional(),
    /** Skip the agent's teardown hook so the run's test data stays; absent is false (ADR-180). */
    keepData: z.boolean().optional(),
    /**
     * The organization's private endpoint bindings (ADR-203), signed by the parent for this project
     * as nlpgo's headers. Merged into every model call to nlpgo; never onto an HTTP agent target's
     * requests. Absent when the organization bound none.
     */
    privateEndpointsHeaders: z.record(z.string(), z.string()).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.script) return;
    if (!data.simulatorModelParams && !data.modelParams) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["simulatorModelParams"],
        message: "No model params for the user simulator, and no modelParams to fall back to",
      });
    }
    if (!data.judgeModelParams && !data.modelParams) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["judgeModelParams"],
        message: "No model params for the judge, and no modelParams to fall back to",
      });
    }
  });
export interface ChildProcessJobDataSchema extends Named<
  typeof ChildProcessJobDataSchemaDefinition
> {}
export const ChildProcessJobDataSchema: ChildProcessJobDataSchema =
  ChildProcessJobDataSchemaDefinition;
export type ChildProcessJobData = z.infer<typeof ChildProcessJobDataSchema>;

/**
 * One "test agent" turn, run in a scenario child like a simulation so the agent's adapter never
 * runs in the process that serves the request. The child answers with one AgentTestTurnAnswer line.
 */
const AgentTestTurnJobSchemaDefinition = z.object({
  kind: z.literal("agent-test-turn"),
  adapterData: TargetAdapterDataSchema,
  /** Where a code or workflow agent's turn posts, chosen by the same rule as a simulation's. */
  executeSyncRoute: ExecuteSyncRouteSchema,
  parameters: runParameterValuesSchema.default({}),
  message: z.string(),
  /** The call-budget ceiling the turn answers inside (ADR-128). */
  timeoutMs: z.number().int().positive(),
  /** The operator's nlpgo deadlines, as the parent read them; an absent one takes the default. */
  nlpTimeouts: z.object({
    engineCodeBlockTimeoutSeconds: z.number().optional(),
    maxTimeoutMs: z.number().optional(),
  }),
  /**
   * The organization's private endpoint bindings (ADR-203), signed by the parent for this
   * project. Only a workflow target's direct call to nlpgo sends them. Absent when the
   * organization bound none.
   */
  privateEndpointsHeaders: z.record(z.string(), z.string()).optional(),
});
export interface AgentTestTurnJobSchema extends Named<typeof AgentTestTurnJobSchemaDefinition> {}
export const AgentTestTurnJobSchema: AgentTestTurnJobSchema = AgentTestTurnJobSchemaDefinition;
export type AgentTestTurnJob = z.infer<typeof AgentTestTurnJobSchema>;

/** What a scenario child reads off stdin: one agent-test turn, or a simulation. */
const ScenarioChildJobSchemaDefinition = z.union([
  AgentTestTurnJobSchema,
  ChildProcessJobDataSchema,
]);
export interface ScenarioChildJobSchema extends Named<typeof ScenarioChildJobSchemaDefinition> {}
export const ScenarioChildJobSchema: ScenarioChildJobSchema = ScenarioChildJobSchemaDefinition;
export type ScenarioChildJob = z.infer<typeof ScenarioChildJobSchema>;

/**
 * The last line a turn's child writes: the agent's output and how long the call took, or why it
 * did not answer. `timeoutMs` is present only when the call deadline elapsed.
 */
const AgentTestTurnAnswerSchemaDefinition = z.union([
  z.object({ success: z.literal(true), output: z.unknown(), durationMs: z.number() }),
  z.object({ success: z.literal(false), error: z.string(), timeoutMs: z.number().optional() }),
]);
export interface AgentTestTurnAnswerSchema extends Named<
  typeof AgentTestTurnAnswerSchemaDefinition
> {}
export const AgentTestTurnAnswerSchema: AgentTestTurnAnswerSchema =
  AgentTestTurnAnswerSchemaDefinition;
export type AgentTestTurnAnswer = z.infer<typeof AgentTestTurnAnswerSchema>;
