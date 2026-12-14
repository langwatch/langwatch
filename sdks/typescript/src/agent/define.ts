/**
 * `connectAgent`: the function that runs an agent becomes a simulation target.
 * @see specs/typescript-sdk/agent-wrapper.feature
 */

import { ConsoleLogger, type Logger } from "../logger";
import { getSharedClient, warnOnce, type AgentRuntime } from "./client";
import { resolveEnabled, resolveEnvironment, resolveInstanceLabel } from "./identity";
import type {
  AgentMessage,
  AgentParameterValue,
  CallRun,
  JsonSchemaObject,
  RegisterAgent,
  ScenarioState,
} from "./protocol";
import {
  AgentParameterError,
  createParameterReader,
  inputSchemaHash,
  inputSchemaProblem,
  parameterSpecsFromSchema,
  toParameterSchema,
  type InferStandardOutput,
  type ParameterDefinition,
  type ParameterDefinitions,
  type ParameterInput,
  type StandardJsonSchema,
} from "./schema";
import type { AgentTransport } from "./transport";

/** The default call timeout, and the cap the platform enforces. */
export const DEFAULT_TIMEOUT_MS = 120_000;
export const MAX_TIMEOUT_MS = 300_000;
export const DEFAULT_CONCURRENCY = 10;

/**
 * What a handler may return: a string, one message, a list of messages, or an
 * output with a session.
 */
export type AgentOutput = string | AgentMessage | AgentMessage[];

/**
 * The output of one turn, the session the agent keeps for the next turn of the
 * same thread, and an update to the scenario's state.
 */
export interface AgentResult {
  output: AgentOutput;
  session?: unknown;
  state?: ScenarioState;
}

export type AgentReply = AgentOutput | AgentResult;

/** The one object a handler receives on every turn. */
export interface AgentCall<P = Record<string, AgentParameterValue>> {
  /** The full conversation, OpenAI style. */
  messages: AgentMessage[];
  /** The messages added since the last turn of this thread. */
  newMessages: AgentMessage[];
  /** The platform's conversation id. */
  threadId: string;
  /**
   * The value the handler returned as `session` on the previous turn of this
   * thread, null on the first.
   */
  session: unknown;
  /** The scenario's state: what setup returned, as the latest turn updated it; null without one. */
  state: ScenarioState | null;
  /** The run parameters, validated and with defaults filled. */
  params: P;
  /**
   * The trace id of the turn, so the agent's own spans join it. Empty when the
   * call carries none.
   */
  traceId: string;
}

export type AgentHandler<P> = (call: AgentCall<P>) => AgentReply | Promise<AgentReply>;

/** The scenario run a hook is called for. */
export type ScenarioRun = CallRun;

type HookAnswer = ScenarioState | undefined | void;

/** Makes the test data before the first turn and returns it as the state. */
export type SetupHook<P> = (run: ScenarioRun, params: P) => HookAnswer | Promise<HookAnswer>;

/** Removes the test data after the last turn; what it returns is shown on the run. */
export type TeardownHook<P> = (
  run: ScenarioRun,
  state: ScenarioState | null,
  params: P,
) => HookAnswer | Promise<HookAnswer>;

/** `agent.scenario`: declares the hooks the platform runs around a scenario's turns (ADR-180). */
export interface ScenarioHooks<P> {
  setup: (hook: SetupHook<P>) => void;
  teardown: (hook: TeardownHook<P>) => void;
}

/** What a direct call of the wrapped function takes: messages, and anything else is optional. */
export interface DirectAgentCall<P> {
  messages: AgentMessage[];
  newMessages?: AgentMessage[];
  threadId?: string;
  session?: unknown;
  state?: ScenarioState | null;
  params?: Partial<P>;
  traceId?: string;
}

export interface ConnectAgentOptions<P extends ParameterInput = ParameterDefinitions> {
  /** The agent name. One row per name and environment on the platform. */
  name: string;
  /**
   * Resolved from LANGWATCH_AGENT_ENVIRONMENT, APP_ENV, ENVIRONMENT, NODE_ENV,
   * else development.
   */
  environment?: string;
  /** A definition map, a Standard JSON Schema object, or a JSON Schema object. */
  parameters?: P;
  /**
   * Whether this process connects. Takes any boolean, so one expression can gate the
   * deployments that connect.
   */
  enabled?: boolean;
  /** Names this instance in the platform. Also LANGWATCH_AGENT_INSTANCE_LABEL. */
  instanceLabel?: string;
  /** Per call, default 120000, at most 300000. */
  timeoutMs?: number;
  /**
   * Calls in flight per instance, default 10. A test suite sends several
   * scenarios at once; the ceiling is there because the model providers rate
   * limit the calls behind them.
   */
  concurrency?: number;
  /** Keep every turn of a thread on the instance that answered the first one. */
  sticky?: boolean;
  apiKey?: string;
  endpoint?: string;
  projectId?: string;
  /**
   * `websocket` (default, falls back to HTTP when the upgrade is refused) or
   * `http`. Also LANGWATCH_AGENT_TRANSPORT.
   */
  transport?: AgentTransport;
  logger?: Logger;
}

/**
 * The wrapped function: callable, and connected until `disconnect()`. `HookP`
 * is `P` for every caller; only the implementation signature widens it, since
 * the hook params are covariant and the call params are not.
 */
export interface ConnectedAgent<P, HookP = P> {
  (call: DirectAgentCall<P>): Promise<AgentResult>;
  readonly name: string;
  readonly environment: string;
  /** The parameter schema as registered. */
  readonly parameters: JsonSchemaObject;
  /**
   * Declares setup and teardown. Declared before the process yields, they ride
   * on the first register; declared later, the agents register again.
   */
  readonly scenario: ScenarioHooks<HookP>;
  /** Send deregister and close the socket when this was the last agent of the process. */
  disconnect: () => Promise<void>;
}

type Widen<V> = V extends string
  ? string
  : V extends number
    ? number
    : V extends boolean
      ? boolean
      : V;

/** The value type when neither `options` nor `type` pin one down: widened from `default`. */
type ParameterValueFallback<D extends ParameterDefinition> = D extends { default: infer V }
  ? Widen<V>
  : string;

/** The value type driven by the declared `type`, falling back to `default`'s widened type. */
type ParameterValueByType<D extends ParameterDefinition> = D extends { type: "number" }
  ? number
  : D extends { type: "boolean" }
    ? boolean
    : D extends { type: "string" }
      ? string
      : ParameterValueFallback<D>;

type ParameterValueOf<D extends ParameterDefinition> = D extends {
  options: readonly (infer O extends string)[];
}
  ? O
  : ParameterValueByType<D>;

/** The `params` type a definition map gives the handler. */
export type InferParameters<P extends ParameterDefinitions> = {
  [K in keyof P]: ParameterValueOf<P[K]>;
};

const isMessage = (value: unknown): value is AgentMessage =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  typeof (value as AgentMessage).role === "string";

/** One of the four reply shapes as the `{ output, session, state }` the result frame carries. */
export function normalizeReply(reply: unknown): AgentResult {
  if (typeof reply === "string") return { output: reply };
  if (Array.isArray(reply)) {
    if (reply.every(isMessage)) return { output: reply };
  }
  if (isMessage(reply)) return { output: reply };
  if (typeof reply === "object" && reply !== null && "output" in reply) {
    const { output, session, state } = reply as {
      output: unknown;
      session?: unknown;
      state?: ScenarioState;
    };
    return {
      output: normalizeReply(output).output,
      ...(session === undefined ? {} : { session }),
      ...(state === undefined ? {} : { state }),
    };
  }
  throw new Error(
    "the agent handler must return a string, a message, a list of messages, or { output, session, state }",
  );
}

const clampTimeout = ({
  timeoutMs,
  logger,
  name,
}: {
  timeoutMs: number | undefined;
  logger: Logger;
  name: string;
}): number => {
  if (timeoutMs === undefined) return DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return DEFAULT_TIMEOUT_MS;
  if (timeoutMs > MAX_TIMEOUT_MS) {
    logger.warn(
      `agent "${name}": timeoutMs ${timeoutMs} is above the ${MAX_TIMEOUT_MS} cap, using the cap`,
    );
    return MAX_TIMEOUT_MS;
  }
  return Math.floor(timeoutMs);
};

/**
 * The setup inputs register sends (ADR-226): the parameter schema, unflattened, and
 * its hash. One register would refuse is left out with a warning, so the agent still
 * registers with its `parameters` alone.
 */
const registeredInputSchema = ({
  schema,
  logger,
  name,
}: {
  schema: JsonSchemaObject;
  logger: Logger;
  name: string;
}): Pick<RegisterAgent, "inputSchema" | "inputSchemaHash"> => {
  const problem = inputSchemaProblem(schema);
  if (problem === null) return { inputSchema: schema, inputSchemaHash: inputSchemaHash(schema) };
  logger.warn(`agent "${name}" registers without an input schema, ${problem}`);
  return {};
};

const readApiKey = (explicit: string | undefined): string | undefined => {
  const candidate = explicit ?? process.env.LANGWATCH_API_KEY;
  return typeof candidate === "string" && candidate.trim() !== "" ? candidate.trim() : undefined;
};

const readProjectId = (explicit: string | undefined): string | undefined => {
  const candidate = explicit ?? process.env.LANGWATCH_PROJECT_ID;
  return typeof candidate === "string" && candidate.trim() !== "" ? candidate.trim() : undefined;
};

/**
 * A schema library object (zod 4, valibot, arktype: anything with Standard
 * Schema and Standard JSON Schema) types `params` as its parsed output and
 * validates every call's values before the handler runs.
 */
export function connectAgent<const S extends StandardJsonSchema>(
  options: ConnectAgentOptions<S> & { parameters: S },
  handler: AgentHandler<InferStandardOutput<S>>,
): ConnectedAgent<InferStandardOutput<S>>;
export function connectAgent<const P extends ParameterDefinitions = Record<string, never>>(
  options: ConnectAgentOptions<P>,
  handler: AgentHandler<InferParameters<P>>,
): ConnectedAgent<InferParameters<P>>;
export function connectAgent(
  options: ConnectAgentOptions<JsonSchemaObject>,
  handler: AgentHandler<Record<string, AgentParameterValue>>,
): ConnectedAgent<Record<string, AgentParameterValue>>;
export function connectAgent(
  options: ConnectAgentOptions<ParameterInput>,
  handler: AgentHandler<Record<string, AgentParameterValue>>,
): ConnectedAgent<Record<string, AgentParameterValue>, Record<string, unknown>> {
  const logger = options.logger ?? new ConsoleLogger({ level: "info", prefix: "LangWatch" });
  const name = options.name?.trim();
  if (!name) throw new Error("connectAgent needs a name");

  const environment = resolveEnvironment({ explicit: options.environment });
  const parameters = toParameterSchema(options.parameters);
  const specs = parameterSpecsFromSchema(parameters);
  const timeoutMs = clampTimeout({ timeoutMs: options.timeoutMs, logger, name });
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? DEFAULT_CONCURRENCY));

  const runHandler = async (
    call: AgentCall<Record<string, AgentParameterValue>>,
  ): Promise<AgentResult> => normalizeReply(await handler(call));

  const readParams = createParameterReader({ input: options.parameters, specs });

  const invoke = async (
    call: DirectAgentCall<Record<string, AgentParameterValue>>,
  ): Promise<AgentResult> => {
    const params = await readParams(call.params as Record<string, AgentParameterValue> | undefined);
    return runHandler({
      messages: call.messages,
      newMessages: call.newMessages ?? call.messages,
      threadId: call.threadId ?? `local_${Date.now().toString(36)}`,
      session: call.session ?? null,
      state: call.state ?? null,
      params,
      traceId: call.traceId ?? "",
    });
  };

  const hooks: AgentRuntime["hooks"] = {};

  const runtime: AgentRuntime = {
    name,
    environment,
    register: {
      name,
      environment,
      parameters,
      ...registeredInputSchema({ schema: parameters, logger, name }),
      concurrency,
      timeoutMs,
      ...(options.sticky ? { sticky: true } : {}),
      hooks: { setup: false, teardown: false },
    },
    readParams,
    concurrency,
    timeoutMs,
    run: runHandler,
    hooks,
  };

  let detach: (() => Promise<void>) | undefined;
  let refresh: (() => void) | undefined;

  // The register frame is built when the socket opens, so a hook declared
  // before the process yields rides on the first register; a later one registers again.
  const scenario: ScenarioHooks<Record<string, AgentParameterValue>> = {
    setup: (hook) => {
      hooks.setup = async ({ run, params }) => hook(run, params);
      runtime.register.hooks = { setup: true, teardown: Boolean(hooks.teardown) };
      refresh?.();
    },
    teardown: (hook) => {
      hooks.teardown = async ({ run, state, params }) => hook(run, state, params);
      runtime.register.hooks = { setup: Boolean(hooks.setup), teardown: true };
      refresh?.();
    },
  };

  if (!resolveEnabled({ explicit: options.enabled })) {
    logger.debug(`agent "${name}" not connected to LangWatch: the connection is disabled`);
  } else {
    const apiKey = readApiKey(options.apiKey);
    if (!apiKey) {
      warnOnce({
        logger,
        key: "no-api-key",
        message: `agent "${name}" not connected to LangWatch: no API key. Set LANGWATCH_API_KEY to run simulations against it.`,
      });
    } else {
      const client = getSharedClient({
        apiKey,
        endpoint: options.endpoint,
        projectId: readProjectId(options.projectId),
        instanceLabel: resolveInstanceLabel({ explicit: options.instanceLabel }),
        transport: options.transport,
        logger,
      });
      client.addAgent(runtime);
      detach = () => client.removeAgent(runtime);
      refresh = () => client.refreshAgents();
    }
  }

  const connected = Object.assign(invoke, {
    environment,
    parameters,
    scenario,
    disconnect: async (): Promise<void> => {
      if (!detach) return;
      const release = detach;
      detach = undefined;
      refresh = undefined;
      await release();
    },
  });
  // A function's own `name` is read-only but configurable, so it is defined rather than assigned.
  Object.defineProperty(connected, "name", { value: name, configurable: true });

  return connected as ConnectedAgent<Record<string, AgentParameterValue>, Record<string, unknown>>;
}

export { AgentParameterError };
