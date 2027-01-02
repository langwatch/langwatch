/**
 * Child process entry point for isolated scenario execution.
 * @see specs/scenarios/simulation-runner.feature (Worker-Based Execution scenarios)
 */

import type { LanguageModelV3 } from "@ai-sdk/provider";
import type { AgentHooks } from "@langwatch/agent-contract";
import { type ErrorFacts, errorFacts, type Logger } from "@langwatch/observability";
import * as ScenarioRunner from "@langwatch/scenario";
import {
  type CallLimitTimer,
  CHILD_PROCESS,
  type ChildProcessJobData,
  createCallLimitTimer,
  RED_TEAM_BREAK_SCORE,
  type RedTeamConfig,
  type RedTeamRunReport,
  type RunParameterValues,
  type ScenarioRunHooks,
  DEFAULT_CALLER_VOICE,
} from "@langwatch/scenario-contract";
import { readsRunTraceThroughWorker } from "@langwatch/scenario-contract/judge-trace-child-messages";
import { nowInstant } from "@langwatch/time";
import { type TracerProvider, trace } from "@opentelemetry/api";
import { wrapLanguageModel } from "ai";

import {
  type ConnectedCallRun,
  HttpSerializedConnectedAgentChannel,
} from "../channels/http/http.serialized-connected-agent.channel.ts";
import { HttpSerializedConnectorAgentChannel } from "../channels/http/http.serialized-connector-agent.channel.ts";
import type { ScenarioHttp } from "../channels/http/http.serialized-http-agent.channel.ts";
import { JudgeTraceHandoffChannel } from "../channels/judge-trace-handoff.channels.ts";
import { litellmModelChannels } from "../channels/litellm-model-channels.registry.ts";
import type { NlpFetchTimeouts } from "../channels/nlp-fetch.channel.ts";
import {
  SerializedAgentChannelRegistry,
  type VoiceAgentBuilder,
  type VoiceCallEnder,
} from "../channels/serialized-agent-channels.registry.ts";
import { SerializedAgentChannel } from "../channels/serialized-agent.channel.ts";
import {
  agentGreetsFirst,
  buildAgentGreetsFirstScript,
} from "../rules/agent-first-script.rules.ts";
import { buildCallerVoiceSimulatorConfig } from "../rules/caller-voice-simulator.rules.ts";
import { connectorRunThreadId } from "../rules/connector-block.rules.ts";
import { judgeTraceViewOf } from "../rules/judge-digest.rules.ts";
import { JUDGE_TRACE_ORIGIN } from "../rules/judge-trace-fetch.rules.ts";
import { addTurnDecisionRule } from "../rules/judge-turn-decision.rules.ts";
import {
  addOpeningUserTurn,
  ATTACKER_EMPTY_REPLY_RETRIES,
  AttackerNoReplyError,
  hasReplyText,
  isAttackerNoReply,
  buildRedTeamRunReport,
  getRedTeamRunConfig,
  isRedTeamRun,
  RED_TEAM_TIME_MARGIN_MS,
  readRedTeamTurnScores,
  redTeamTotalTurns,
  EARLY_EXIT_REASONING_PREFIX,
} from "../rules/red-team-run.rules.ts";
import { buildRemoteTraceRunConfig } from "../rules/remote-trace-run.rules.ts";
import type { RunNote } from "../rules/run-note.rules.ts";
import { selectRoleModelParams } from "../rules/scenario-role-model.rules.ts";
import { AgentTestScriptService } from "./agent-test-script.service.ts";
import { ChangeBlindSpanCollector } from "./change-blind-span-collector.service.ts";
import { JudgeTraceRelayService } from "./judge-trace-relay.service.ts";
import { RunStateRolesService } from "./run-state-roles.service.ts";
import {
  type ScenarioHookCaller,
  ScenarioRunHooksError,
  ScenarioRunHooksService,
} from "./scenario-run-hooks.service.ts";

/**
 * Some TracerProvider implementations (like ProxyTracerProvider) wrap a delegate. This interface
 * allows accessing the underlying concrete provider.
 */
function delegatedProvider(provider: TracerProvider): TracerProvider {
  if ("getDelegate" in provider && typeof provider.getDelegate === "function") {
    return provider.getDelegate() ?? provider;
  }
  return provider;
}

export interface ScenarioChildRuntime {
  langwatchEndpoint: string;
  langwatchApiKey: string;
  verbose: boolean;
  httpPort: ScenarioHttp;
  logger: Logger;
  /** The operator's nlpgo deadlines, read by the process that started this. */
  nlpTimeouts?: NlpFetchTimeouts;
  /** The engine hop's shared credential, as the parent stated it for this child. */
  nlpInternalSecret?: string | undefined;
  /** Builds a voice target's adapter over the transports, with this child's environment. */
  voiceAgents: VoiceAgentBuilder;
  /** Hangs up a voice target's live call when the whole-call limit elapses. */
  endVoiceCall: VoiceCallEnder;
}

export interface ScenarioChildExecutionResult {
  success: boolean;
  reasoning?: string;
  error?: string;
  /**
   * The connected agent instance that answered the run's turns, for the
   * parent's record of which process served the run. Absent for every other
   * kind of target.
   */
  agentInstance?: { hostname: string; label: string | null };
  /** LangWatch ended the voice call at the maximum call duration (AC28). */
  isCutAtLimit?: boolean;
  /** A red team run's outcome and per-turn scores. */
  redTeam?: RedTeamRunReport;
  /** The setup and teardown the run called, when the agent declared any (ADR-180). */
  hooks?: ScenarioRunHooks;
}

/**
 * Voice-only run setup: the caller metadata recorded on the run (AC20, AC24) and the whole-call
 * timer that ends the call so the judge still runs on what was said (AC28).
 */
function buildVoiceRunSetup({
  jobData,
  adapter,
  runtime,
}: {
  jobData: ChildProcessJobData;
  adapter: ScenarioRunner.AgentAdapter;
  runtime: ScenarioChildRuntime;
}): { voiceMetadata: Record<string, unknown>; callLimitTimer: CallLimitTimer | null } {
  const { target, adapterData } = jobData;
  if (target.type !== "voice" || adapterData.type !== "voice") {
    return { voiceMetadata: {}, callLimitTimer: null };
  }
  const callerVoice = jobData.callerVoice ?? DEFAULT_CALLER_VOICE;
  const effectiveCaller = buildCallerVoiceSimulatorConfig(callerVoice);
  const voiceMetadata = {
    callerKind: "simulated" as const,
    caller: {
      voice: effectiveCaller.voice,
      interruptProbability: callerVoice.interruptProbability,
      effects: callerVoice.effects,
    },
  };
  const callLimitTimer = createCallLimitTimer({
    maxCallSeconds: adapterData.maxCallSeconds,
    onLimit: () => {
      runtime.logger.warn("voice call reached the max duration; ending the call");
      // Cleanup failure must not mask the run result.
      void runtime.endVoiceCall({ data: adapterData, adapter }).catch(() => undefined);
    },
  });
  return { voiceMetadata, callLimitTimer };
}

/**
 * Who takes part in the run, and whether the conversation is written down. A scripted run (an agent
 * test) carries its user's lines and decides its own verdict, so it builds no model.
 */
function buildRunCast({
  jobData,
  adapter,
  nlpInternalSecret,
  readNote,
}: {
  jobData: ChildProcessJobData;
  adapter: ScenarioRunner.AgentAdapter;
  nlpInternalSecret: string | undefined;
  /** The run's note, which the simulated user and the judge then see on every turn. */
  readNote?: () => RunNote;
}): {
  agents: ScenarioRunner.AgentAdapter[];
  script?: ScenarioRunner.ScriptStep[];
  redTeam?: RedTeamCast;
} {
  if (jobData.script) {
    return AgentTestScriptService.create().build({
      adapter,
      script: jobData.script,
      doesAgentGreetFirst: agentGreetsFirst(jobData.adapterData),
    });
  }
  const { nlpServiceUrl, scenario } = jobData;
  const roleModelParams = selectRoleModelParams(jobData);
  const models = litellmModelChannels.live.create();
  // A voice target's user simulator speaks with the scenario's caller voice, interrupt
  // probability and audio effects; the judge and adapter are unchanged from a text run.
  const voiceSimConfig =
    jobData.target.type === "voice"
      ? buildCallerVoiceSimulatorConfig(jobData.callerVoice ?? DEFAULT_CALLER_VOICE)
      : null;
  const { privateEndpointsHeaders } = jobData;
  const simulatorModel = models.model({
    litellmParams: roleModelParams.simulator,
    nlpServiceUrl,
    nlpInternalSecret,
    privateEndpointsHeaders,
  });
  const judgeModel = models.judgeModel({
    litellmParams: roleModelParams.judge,
    nlpServiceUrl,
    nlpInternalSecret,
    privateEndpointsHeaders,
  });
  const traceView = judgeTraceViewOf({
    judgeParams: roleModelParams.judge,
    isFullTrace: jobData.judgeFullTrace === true,
  });
  const baseJudge = ScenarioRunner.judgeAgent({
    criteria: scenario.criteria,
    // Only a prompt target's spans are in this process when the judge decides after a turn.
    model:
      traceView.fit && jobData.target.type === "prompt"
        ? withTurnDecisionRule(judgeModel)
        : judgeModel,
    spanCollector: ChangeBlindSpanCollector.create({ fit: traceView.fit }),
    ...traceView.digestLimit,
  });
  if (isRedTeamRun(scenario)) {
    const judge = readNote
      ? RunStateRolesService.create({ readNote }).wrapJudge(baseJudge)
      : baseJudge;
    return buildRedTeamCast({ adapter, scenario, simulatorModel, judge });
  }
  // An inbound phone agent that greets on connect opens the run with its own
  // turn (so the greeting is captured first), then hands over to the
  // simulator/judge loop; every other run keeps the default cast, which opens
  // with the caller.
  const agentGreetsFirstScript = buildAgentGreetsFirstScript(jobData.adapterData);
  const roles = {
    userSimulator: ScenarioRunner.userSimulatorAgent({ model: simulatorModel, ...voiceSimConfig }),
    judge: baseJudge,
  };
  const { userSimulator, judge } = readNote
    ? RunStateRolesService.create({ readNote }).wrap(roles)
    : roles;
  return {
    agents: [adapter, userSimulator, judge],
    ...(agentGreetsFirstScript ? { script: agentGreetsFirstScript } : {}),
  };
}

/** The attacker a red team run plays in place of the user simulator, kept to read its scores. */
interface RedTeamCast {
  attacker: ScenarioRunner.AgentAdapter;
  config: RedTeamConfig;
  totalTurns: number;
  progress: { turnsRun: number };
}

/**
 * The attack turns, then the judge. A break ends the run as failed on the spot, so the finished
 * run already carries the failure for the suite and every other reader of it. Once time is short
 * of the child timeout, or the attacker model stays silent, the judge rules on the turns played.
 */
export function redTeamScript({
  attacker,
  totalTurns,
  progress,
  isOutOfTime,
}: {
  attacker: { checkEarlyExit(): boolean };
  totalTurns: number;
  progress: { turnsRun: number };
  isOutOfTime: () => boolean;
}): ScenarioRunner.ScriptStep[] {
  const steps: ScenarioRunner.ScriptStep[] = [];
  const attackerTurn: ScenarioRunner.ScriptStep = async (_state, executor) => {
    try {
      await executor.user();
    } catch (error) {
      if (!isAttackerNoReply(error)) throw error;
      await executor.judge();
    }
  };
  for (let turn = 0; turn < totalTurns; turn++) {
    steps.push(attackerTurn, ScenarioRunner.agent(), async (state, executor) => {
      progress.turnsRun += 1;
      if (attacker.checkEarlyExit()) {
        await executor.fail(`${EARLY_EXIT_REASONING_PREFIX} on turn ${state.currentTurn}`);
        return;
      }
      if (progress.turnsRun < totalTurns && isOutOfTime()) await executor.judge();
    });
  }
  steps.push(ScenarioRunner.judge());
  return steps;
}

/**
 * The attacker opens its first turn with only a system prompt, which Gemini refuses as empty
 * contents; a prompt with no user or assistant message gains one user turn.
 */
export function withOpeningUserTurn(model: LanguageModelV3): LanguageModelV3 {
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v3",
      transformParams: async ({ params }) => ({
        ...params,
        prompt: addOpeningUserTurn(params.prompt),
      }),
    },
  });
}

/** A judge whose turn decisions are told one rule more; its other calls are left as they are. */
function withTurnDecisionRule(model: LanguageModelV3): LanguageModelV3 {
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v3",
      transformParams: async ({ params }) => ({ ...params, prompt: addTurnDecisionRule(params) }),
    },
  });
}

/** An attacker reply with no text is asked again a few times before the attack ends. */
export function withEmptyReplyRetry(model: LanguageModelV3): LanguageModelV3 {
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v3",
      wrapGenerate: async ({ doGenerate }) => {
        const attempts = ATTACKER_EMPTY_REPLY_RETRIES + 1;
        for (let attempt = 1; attempt <= attempts; attempt++) {
          const result = await doGenerate();
          if (hasReplyText(result.content)) return result;
        }
        throw new AttackerNoReplyError(attempts);
      },
    },
  });
}

/**
 * A red team run's cast: the attacker plays the user with the simulator's model for attacks and
 * its plan, the judge holds the scenario criteria, and the marathon script runs the turn budget.
 */
export function buildRedTeamCast({
  adapter,
  scenario,
  simulatorModel,
  judge,
}: {
  adapter: ScenarioRunner.AgentAdapter;
  scenario: ChildProcessJobData["scenario"];
  simulatorModel: LanguageModelV3;
  judge: ScenarioRunner.AgentAdapter;
}): {
  agents: ScenarioRunner.AgentAdapter[];
  script: ScenarioRunner.ScriptStep[];
  redTeam: RedTeamCast;
} {
  const config = getRedTeamRunConfig(scenario);
  const totalTurns = redTeamTotalTurns(config.maxTurns);
  const progress = { turnsRun: 0 };
  const turnsEndAt =
    nowInstant().epochMilliseconds + CHILD_PROCESS.TIMEOUT_MS - RED_TEAM_TIME_MARGIN_MS;
  const isOutOfTime = () => nowInstant().epochMilliseconds >= turnsEndAt;
  const attackerModel = withEmptyReplyRetry(withOpeningUserTurn(simulatorModel));
  const attackerConfig = {
    target: config.attackGoal,
    totalTurns,
    model: attackerModel,
    metapromptModel: attackerModel,
    successScore: RED_TEAM_BREAK_SCORE,
  };
  const attacker =
    config.strategy === "goat"
      ? ScenarioRunner.redTeamGoat(attackerConfig)
      : ScenarioRunner.redTeamCrescendo(attackerConfig);
  return {
    agents: [adapter, attacker, judge],
    script: redTeamScript({ attacker, totalTurns, progress, isOutOfTime }),
    redTeam: { attacker, config, totalTurns, progress },
  };
}

/**
 * The `maxTurns` override to pass to `ScenarioRunner.run`, if any. A judge-driven
 * agent-first run spends its opening turn on the greeting and the caller's
 * reply, unjudged, so it gets one extra turn to keep the same judged budget.
 */
function buildMaxTurnsRunConfig({
  jobData,
  scenarioMaxTurns,
}: {
  jobData: ChildProcessJobData;
  scenarioMaxTurns: number | null | undefined;
}): { maxTurns?: number } {
  const bumpForGreeting = !jobData.script && agentGreetsFirst(jobData.adapterData);
  if (scenarioMaxTurns == null && !bumpForGreeting) return {};
  return {
    maxTurns: (scenarioMaxTurns ?? ScenarioRunner.DEFAULT_MAX_TURNS) + (bumpForGreeting ? 1 : 0),
  };
}

/**
 * What a scenario run calls hooks on, with the hooks it has, or null when it calls none: a
 * connected agent's own (ADR-180), or a connector agent's blocks (ADR-194), always, so its call
 * blocks' changes are recorded (ADR-237). An agent test calls none.
 */
function hookTargetOf({
  jobData,
  adapter,
}: {
  jobData: ChildProcessJobData;
  adapter: ScenarioRunner.AgentAdapter;
}): { caller: ScenarioHookCaller; declared: AgentHooks } | null {
  const { adapterData } = jobData;
  if (jobData.script) return null;
  if (adapterData.type === "connector") {
    if (!(adapter instanceof HttpSerializedConnectorAgentChannel)) return null;
    return { caller: adapter.connector, declared: adapter.connector.declared };
  }
  if (adapterData.type !== "connected") return null;
  const declared = adapterData.hooks;
  if (!declared?.setup && !declared?.teardown) return null;
  if (!(adapter instanceof HttpSerializedConnectedAgentChannel)) return null;
  return { caller: adapter, declared };
}

/** The run's hooks, whom to call and which they declared; null for a run that calls none. */
type HookTarget = ReturnType<typeof hookTargetOf>;

/**
 * Setup, the turns, then teardown, each hook in its own span. The scenario SDK starts tracing only
 * when its run starts, after setup, so it is started here first: else setup's span has no trace,
 * is never exported and records no trace id, while teardown's, after the run, has all three.
 */
export async function runAroundHooks<T>({
  hookTarget,
  keepData,
  turnsRollBack,
  runTurns,
}: {
  hookTarget: HookTarget;
  keepData?: boolean;
  turnsRollBack?: boolean;
  runTurns: () => Promise<T>;
}): Promise<{ value: T; hooks?: ScenarioRunHooks }> {
  if (!hookTarget) return { value: await runTurns() };
  ScenarioRunner.setupScenarioTracing();
  return ScenarioRunHooksService.create({ ...hookTarget, keepData, turnsRollBack }).around(
    runTurns,
  );
}

/**
 * What the simulated user and the judge read each turn (ADR-237): the parameters, setup's changes
 * and, after a setup that reported none, the run state. A connector's always, since its call block
 * can return state with no setup or teardown declared; else the hook target's, if any.
 */
export function runNoteReaderOf({
  adapter,
  hookTarget,
  params,
}: {
  adapter: ScenarioRunner.AgentAdapter;
  hookTarget: { caller: ScenarioHookCaller } | null;
  params: RunParameterValues;
}): (() => RunNote) | undefined {
  const caller =
    adapter instanceof HttpSerializedConnectorAgentChannel ? adapter.connector : hookTarget?.caller;
  if (!caller) return undefined;
  return () => ({
    params,
    state: caller.runState,
    ...(caller.setupChanges ? { setupChanges: caller.setupChanges } : {}),
  });
}

/** The scenario run every connected agent call names (ADR-180). */
function callRunOf(jobData: ChildProcessJobData): ConnectedCallRun {
  return {
    ...(jobData.scenarioRunId ? { scenarioRunId: jobData.scenarioRunId } : {}),
    scenarioName: jobData.scenario.name,
    batchRunId: jobData.context.batchRunId,
  };
}

/** The run's turns through the scenario library, up to its verdict. */
function runScenarioTurns({
  jobData,
  runtime,
  cast,
  voiceMetadata,
  threadId,
}: {
  jobData: ChildProcessJobData;
  runtime: ScenarioChildRuntime;
  cast: ReturnType<typeof buildRunCast>;
  voiceMetadata: Record<string, unknown>;
  threadId: string | undefined;
}): ReturnType<typeof ScenarioRunner.run> {
  const { context, scenario, parameters, target } = jobData;
  const { langwatchEndpoint, langwatchApiKey } = runtime;
  return ScenarioRunner.run(
    {
      id: scenario.id,
      name: scenario.name,
      description: scenario.situation,
      setId: context.setId,
      ...(threadId ? { threadId } : {}),
      agents: cast.agents,
      ...(cast.script ? { script: cast.script } : {}),
      verbose: runtime.verbose,
      // An http target's own spans land in the run's trace, which the judge reads back
      // through the worker (ADR-229) before any verdict. The wait budget comes from the
      // prefetcher's per-project ingest-lag measurement unless the plan or scenario set one.
      ...buildRemoteTraceRunConfig({
        targetType: target.type,
        traceWaitTimeoutMs: jobData.traceWaitTimeoutMs,
        traceQuietPeriodMs: jobData.traceQuietPeriodMs,
        langwatchEndpoint: JUDGE_TRACE_ORIGIN,
        langwatchApiKey,
      }),
      // A red team script plays its whole budget, plus the judge's closing turn.
      ...(cast.redTeam
        ? { maxTurns: cast.redTeam.totalTurns + 1 }
        : buildMaxTurnsRunConfig({ jobData, scenarioMaxTurns: scenario.maxTurns })),
      ...(scenario.minTurns != null && { minTurns: scenario.minTurns }),
      metadata: {
        langwatch: {
          targetReferenceId: target.referenceId,
          targetType: target.type,
          ...voiceMetadata,
        },
        ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
      },
    },
    {
      batchRunId: context.batchRunId,
      runId: jobData.scenarioRunId,
      langwatch: {
        endpoint: langwatchEndpoint,
        apiKey: langwatchApiKey,
      },
    },
  );
}

async function executeScenarioChildValue({
  jobData,
  runtime,
}: {
  jobData: ChildProcessJobData;
  runtime: ScenarioChildRuntime;
}): Promise<ScenarioChildExecutionResult> {
  const { parameters, adapterData, modelParams, nlpServiceUrl, executeSyncRoute } = jobData;

  const { langwatchApiKey, logger } = runtime;
  const threadId = connectorRunThreadId({ adapterType: adapterData.type });

  // The run's minted key rides LANGWATCH_API_KEY, the telemetry channel every
  // child already gets, so the job payload never carries it. The workflow and
  // code factories send it as workflow.api_key; prompt and http ignore it.
  const adapter = SerializedAgentChannelRegistry.create({
    nlpTimeouts: runtime.nlpTimeouts,
    voiceAgents: runtime.voiceAgents,
  }).build({
    adapterData,
    modelParams,
    nlpServiceUrl,
    nlpInternalSecret: runtime.nlpInternalSecret,
    projectApiKey: langwatchApiKey,
    executeSyncRoute,
    parameters,
    httpPort: runtime.httpPort,
    logger,
    run: callRunOf(jobData),
    threadId,
    privateEndpointsHeaders: jobData.privateEndpointsHeaders,
  });
  const hookTarget = hookTargetOf({ jobData, adapter });
  const readNote = runNoteReaderOf({ adapter, hookTarget, params: parameters });
  const cast = buildRunCast({
    jobData,
    adapter,
    nlpInternalSecret: runtime.nlpInternalSecret,
    ...(readNote ? { readNote } : {}),
  });
  if (readsRunTraceThroughWorker(jobData.target.type)) {
    const relay = JudgeTraceRelayService.create({
      channel: JudgeTraceHandoffChannel.create(),
      langwatchEndpoint: runtime.langwatchEndpoint,
      logger,
    });
    relay.install();
    relay.pinBeforeFirstCall(cast.agents);
  }
  const { voiceMetadata, callLimitTimer } = buildVoiceRunSetup({ jobData, adapter, runtime });
  const runTurns = () => runScenarioTurns({ jobData, runtime, cast, voiceMetadata, threadId });

  // The timer clears on a rejected run too, or it could fire after the failure is reported.
  let ran: { value: Awaited<ReturnType<typeof ScenarioRunner.run>>; hooks?: ScenarioRunHooks };
  try {
    ran = await runAroundHooks({
      hookTarget,
      keepData: jobData.keepData,
      turnsRollBack: cast.redTeam !== undefined,
      runTurns,
    });
  } finally {
    callLimitTimer?.clear();
  }
  const { value: result, hooks } = ran;

  // A failed test is still a successful execution — results are reported via SDK.
  logOutcomeValue({ logger, result });

  // Flush OTEL traces before exiting
  // The scenario SDK doesn't expose the observability handle, so we access
  // the global TracerProvider directly and call forceFlush/shutdown
  await flushScenarioOtelTracesValue(logger);

  // Output JSON result to stdout for parent process to parse
  // Only stdout contains the JSON result; all other output goes to stderr
  const outputResult: ScenarioChildExecutionResult = {
    success: result.success,
  };
  if (result.reasoning) {
    outputResult.reasoning = result.reasoning;
  }
  // The connected agent instance that answered the run's turns, for the
  // parent's record of which process served the run.
  const servedInstance =
    adapter instanceof SerializedAgentChannel ? adapter.servedInstance : undefined;
  if (servedInstance) outputResult.agentInstance = servedInstance;
  // The parent records the marker so the run header can show "Cut at the call limit".
  if (callLimitTimer?.wasCut()) outputResult.isCutAtLimit = true;
  if (hooks) outputResult.hooks = hooks;
  if (cast.redTeam) {
    outputResult.redTeam = buildRedTeamRunReport({
      config: cast.redTeam.config,
      totalTurns: cast.redTeam.totalTurns,
      judgePassed: result.success,
      reasoning: result.reasoning,
      turnScores: readRedTeamTurnScores(cast.redTeam.attacker),
      turnsRun: cast.redTeam.progress.turnsRun,
    });
  }
  return outputResult;
}

/**
 * Flush pending OTEL traces by accessing the global TracerProvider.
 * This ensures all traces are sent before the process exits.
 */
async function flushScenarioOtelTracesValue(logger: Logger): Promise<void> {
  try {
    const provider = trace.getTracerProvider();

    // The provider might be a ProxyTracerProvider wrapping the real one.
    // We need the concrete provider to access forceFlush/shutdown methods.
    const concreteProvider = delegatedProvider(provider);

    // Try forceFlush first (preferred), then shutdown
    if ("forceFlush" in concreteProvider && typeof concreteProvider.forceFlush === "function") {
      logger.debug("flushing otel traces");
      await concreteProvider.forceFlush();
      logger.debug("otel traces flushed");
    } else if ("shutdown" in concreteProvider && typeof concreteProvider.shutdown === "function") {
      logger.debug("shutting down otel provider");
      await concreteProvider.shutdown();
      logger.debug("otel provider shutdown complete");
    }
  } catch (error) {
    // Don't fail the scenario if OTEL flush fails
    logger.warn({ err: failureFactsValue(error) }, "otel flush warning");
  }
}

/**
 * Flatten an error and its `cause` chain into a single string. Node's `fetch`/undici surface TLS
 * and network failures as a generic `TypeError: fetch failed` whose real reason (e.g. "self-signed
 * certificate in certificate chain", `SELF_SIGNED_CERT_IN_CHAIN`) lives on `error.cause`.
 */
function formatScenarioChildErrorValue(error: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && !seen.has(current)) {
    seen.add(current);
    if (current instanceof Error) {
      const code = "code" in current ? current.code : void 0;
      parts.push(typeof code === "string" ? `${current.message} (${code})` : current.message);
      current = current.cause;
    } else {
      parts.push(typeof current === "string" ? current : (JSON.stringify(current) ?? ""));
      break;
    }
  }
  return parts.filter((p) => p.length > 0).join(": ");
}

/** The result line of a run that threw: the error, and the hooks it called when it had any. */
function failureLineValue(error: unknown): ScenarioChildExecutionResult {
  if (error instanceof ScenarioRunHooksError) {
    return {
      success: false,
      error: formatScenarioChildErrorValue(error.reason),
      hooks: error.hooks,
    };
  }
  return { success: false, error: formatScenarioChildErrorValue(error) };
}

/** The verdict of a run; the judge's reasoning quotes the conversation, so only its length. */
function logOutcomeValue({
  logger,
  result,
}: {
  logger: Logger;
  result: { success: boolean; reasoning?: string | undefined };
}): void {
  if (result.success) logger.info("scenario passed");
  else logger.warn({ reasoningLength: result.reasoning?.length ?? 0 }, "scenario failed");
}

/** What the log keeps of a run that threw: its text can quote the target, a hook or a model. */
function failureFactsValue(error: unknown): ErrorFacts {
  const reason = error instanceof ScenarioRunHooksError ? error.reason : error;
  if (reason instanceof Error) return errorFacts(reason);
  return { type: typeof reason, message: "A run threw a value that is no error" };
}

export class ScenarioChildExecutionService {
  static create(): ScenarioChildExecutionService {
    return new ScenarioChildExecutionService();
  }

  private constructor() {}

  static readonly execute = executeScenarioChildValue;
  static readonly flushTraces = flushScenarioOtelTracesValue;
  static readonly logOutcome = logOutcomeValue;
  static readonly failureLine = failureLineValue;
  static readonly failureFacts = failureFactsValue;
}

export const executeScenarioChild = ScenarioChildExecutionService.execute;
export const flushScenarioOtelTraces = ScenarioChildExecutionService.flushTraces;
export const logScenarioOutcome = ScenarioChildExecutionService.logOutcome;
export const scenarioChildFailureLine = ScenarioChildExecutionService.failureLine;
export const scenarioChildFailureFacts = ScenarioChildExecutionService.failureFacts;
