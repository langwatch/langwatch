/**
 * Runs a Scenario Connector agent's blocks (ADR-194): setup and teardown as the run's hooks, the
 * call once per turn. Keeps what setup returned and scrubs every value it hands on.
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */

import { type AgentHooks, checkChangesLimits } from "@langwatch/agent-contract";
import { generate } from "@langwatch/ksuid";
import type {
  ConnectorAgentData,
  RunParameterValues,
  ScenarioCallChanges,
} from "@langwatch/scenario-contract";
import { trace } from "@opentelemetry/api";

import type { ConnectorBlockChannel } from "../channels/connector-block.channel.ts";
import {
  type ConnectorBlockKind,
  type ConnectorMessage,
  type ConnectorObject,
  type ConnectorRun,
  ConnectorBlockError,
  connectorBlockInput,
  connectorBlockOutputs,
  connectorBlockWorkflow,
  connectorCallReply,
  connectorCallState,
  connectorChanges,
  connectorCodeTimeoutMs,
  connectorIdempotencyKey,
  connectorSetupAnswer,
  connectorTeardownAnswer,
  secretScrubberOf,
  type SecretScrubber,
} from "../rules/connector-block.rules.ts";
import {
  capErrorDetail,
  redactInternalAddresses,
  stripErrorNoise,
} from "../rules/execution-error.rules.ts";
import {
  recordChangeEvents,
  type ScenarioHookAnswer,
  type ScenarioHookCaller,
} from "./scenario-run-hooks.service.ts";

type HookKind = Exclude<ConnectorBlockKind, "call">;

/** One turn as the call block gets it. */
export type ConnectorTurn = { message: string; history: ConnectorMessage[] };

type ScenarioConnectorOptions = {
  config: ConnectorAgentData;
  channel: ConnectorBlockChannel;
  projectApiKey: string;
  parameters?: RunParameterValues;
  run?: ConnectorRun;
  /** The conversation id the scenario plays its turns under; absent outside a scenario run. */
  threadId?: string;
  /** Fixed in a test; a fresh id per run otherwise. */
  attemptId?: string;
};

/** Teardown's answer as the run shows it: its returned object and changes, each scrubbed. */
function scrubbedTeardownAnswer({
  outputs,
  scrubber,
}: {
  outputs: ConnectorObject;
  scrubber: SecretScrubber;
}): ScenarioHookAnswer {
  const answer = connectorTeardownAnswer(outputs);
  return {
    ...(answer.state ? { state: scrubber.json(answer.state) } : {}),
    ...(answer.changes ? { changes: scrubber.json(answer.changes) } : {}),
  };
}

/** One run of a connector agent, holding the state and run-scoped secrets setup returned. */
export class ScenarioConnectorService implements ScenarioHookCaller {
  static create(options: ScenarioConnectorOptions): ScenarioConnectorService {
    return new ScenarioConnectorService(options);
  }

  private readonly config: ConnectorAgentData;
  private readonly channel: ConnectorBlockChannel;
  private readonly projectApiKey: string;
  private readonly parameters: RunParameterValues;
  private readonly run: ConnectorRun;
  private readonly threadId: string | undefined;
  private readonly attemptId: string;
  private state: ConnectorObject | null = null;
  private keptSetupChanges: string[] | undefined;
  private readonly turnChanges: ScenarioCallChanges[] = [];
  private turnCount = 0;
  private secrets: Record<string, string> = {};
  /** Every secret value setup returned, kept or refused, so none is shown. */
  private setupSecretValues: string[] = [];
  private scrubber: SecretScrubber | null = null;

  private constructor(options: ScenarioConnectorOptions) {
    this.config = options.config;
    this.channel = options.channel;
    this.projectApiKey = options.projectApiKey;
    this.parameters = options.parameters ?? {};
    this.run = options.run ?? {};
    this.threadId = options.threadId;
    this.attemptId = options.attemptId ?? generate("hookattempt").toString();
  }

  /**
   * The hooks the run calls: a block's own, and setup whenever the connector is refused, so the
   * refusal is recorded and the run is not scored.
   */
  get declared(): AgentHooks {
    const { setup, teardown, refusal } = this.config;
    return { setup: Boolean(setup) || refusal !== undefined, teardown: Boolean(teardown) };
  }

  /** The run's state: setup's, or the last call's update. Turns, user and judge see it. */
  get runState(): ConnectorObject | null {
    return this.state;
  }

  /** What setup said it changed, scrubbed; absent when it reported none (ADR-237). */
  get setupChanges(): readonly string[] | undefined {
    return this.keptSetupChanges;
  }

  /** The turns whose call block reported changes, scrubbed, in turn order. */
  get callChanges(): readonly ScenarioCallChanges[] {
    return this.turnChanges;
  }

  /**
   * Runs setup or teardown in the code runner, every value scrubbed of secrets. Setup's state,
   * secrets and changes are kept; teardown's object and changes are returned to be shown.
   * @throws ConnectorBlockError when the block fails, times out or answers out of shape.
   */
  async callHook({
    kind,
    timeoutMs,
  }: {
    kind: HookKind;
    timeoutMs: number;
  }): Promise<ScenarioHookAnswer> {
    return this.scrubbingFailures(async () => {
      const block = this.config[kind];
      if (!block) throw this.refusal(kind);
      const outputs = await this.runBlock({ kind, block, timeoutMs });
      if (kind === "teardown") {
        return scrubbedTeardownAnswer({ outputs, scrubber: this.activeScrubber });
      }
      const answer = connectorSetupAnswer({
        outputs,
        projectSecretNames: Object.keys(this.config.secrets),
      });
      // Kept before the answer is judged, so a failed setup's data can still be torn down.
      this.setupSecretValues = answer.secretValues;
      this.scrubber = null;
      this.secrets = answer.secrets;
      this.state = answer.state ? this.scrubbed(answer.state) : null;
      this.keptSetupChanges = answer.changes ? this.activeScrubber.json(answer.changes) : undefined;
      if (answer.problem) throw new ConnectorBlockError({ message: answer.problem });
      return {
        ...(this.state ? { state: this.state } : {}),
        ...(this.keptSetupChanges ? { changes: this.keptSetupChanges } : {}),
      };
    });
  }

  /**
   * Runs the call block for one turn and answers its reply, scrubbed. Its `state` replaces the
   * run's state; its `changes` are kept under the turn and recorded on the turn's span (ADR-237).
   * @throws ConnectorBlockError on a failure, a timeout, no reply, or a bad state.
   */
  async callTurn(turn: ConnectorTurn): Promise<string> {
    return this.scrubbingFailures(async () => {
      const turnIndex = this.turnCount++;
      const outputs = await this.runBlock({
        kind: "call",
        block: this.config.call,
        timeoutMs: this.config.timeoutMs,
        turn,
        turnIndex,
      });
      // The reply is scrubbed as JSON before it is text, where each secret would be JSON-escaped.
      const reply = connectorCallReply({
        outputs,
        scrubbed: (value) => this.activeScrubber.json(value),
      });
      const state = connectorCallState(outputs);
      if (state) this.state = this.scrubbed(state);
      const changes = connectorChanges(outputs);
      if (changes?.length) this.keepTurnChanges({ turn: turnIndex, changes });
      return this.scrub(reply);
    });
  }

  /** A turn's changes, scrubbed; over a limit, none of them and the turn marked (ADR-237). */
  private keepTurnChanges({ turn, changes }: { turn: number; changes: string[] }): void {
    const shown = this.activeScrubber.json(changes);
    if (!checkChangesLimits({ subject: "call block", changes: shown }).ok) {
      this.turnChanges.push({ turn, changes: [], changesTooLarge: true });
      return;
    }
    this.turnChanges.push({ turn, changes: shown });
    // The scenario library runs each agent call inside that turn's span.
    recordChangeEvents({ span: trace.getActiveSpan(), changes: shown });
  }

  /**
   * A refused connector, or a hook without a block, fails before the code runner is called. Only
   * setup records a refusal as failed; a refused teardown never ran, so it records not run.
   */
  private refusal(kind: ConnectorBlockKind): ConnectorBlockError {
    const { refusal } = this.config;
    if (refusal !== undefined && kind === "teardown") {
      return new ConnectorBlockError({
        message: "The connector was refused before any block ran, so teardown did not run.",
        code: "hook_refused",
      });
    }
    return new ConnectorBlockError({
      message: refusal ?? "The connector has no block for this step.",
    });
  }

  private async runBlock({
    kind,
    block,
    timeoutMs,
    turn,
    turnIndex,
  }: {
    kind: ConnectorBlockKind;
    block: ConnectorAgentData["call"];
    timeoutMs: number;
    turn?: ConnectorTurn;
    turnIndex?: number;
  }): Promise<ConnectorObject> {
    if (this.config.refusal !== undefined) throw this.refusal(kind);
    const input = connectorBlockInput({
      kind,
      run: this.run,
      threadId: this.threadId,
      idempotencyKey: connectorIdempotencyKey({
        run: this.run,
        attemptId: this.attemptId,
        kind,
        turn: turnIndex,
      }),
      params: this.parameters,
      state: this.state,
      ...(turn ? { turn: { message: turn.message, history: turn.history } } : {}),
    });
    const workflow = connectorBlockWorkflow({
      workflowId: `scenario-connector-${this.config.agentId}-${kind}`,
      block,
      input,
      params: this.parameters,
      // Setup's own secrets never share a project secret's name (connectorSetupAnswer).
      secrets: kind === "setup" ? this.config.secrets : { ...this.config.secrets, ...this.secrets },
      projectApiKey: this.projectApiKey,
      codeTimeoutMs: connectorCodeTimeoutMs(timeoutMs),
    });
    const rawBody = await this.channel.post({ kind, workflow, input, timeoutMs });
    return connectorBlockOutputs({ kind, rawBody });
  }

  /** Errors reach here uncut: a cut before the scrub could leave a secret's first characters. */
  private async scrubbingFailures<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = error instanceof ConnectorBlockError ? error.code : "hook_failed";
      // Secrets go first: noise stripping and address redaction alter text a secret could match.
      const shown = redactInternalAddresses(stripErrorNoise(this.scrub(message)));
      throw new ConnectorBlockError({ message: capErrorDetail(shown), code });
    }
  }

  /** Every secret value this run has seen: the named ones, all setup returned, the run key. */
  private get knownSecretValues(): string[] {
    return [...Object.values(this.config.secrets), ...this.setupSecretValues, this.projectApiKey];
  }

  /** Built once per set of known secrets, so each string scrubbed does not redo the variants. */
  private get activeScrubber(): SecretScrubber {
    this.scrubber ??= secretScrubberOf(this.knownSecretValues);
    return this.scrubber;
  }

  private scrub(text: string): string {
    return this.activeScrubber.text(text);
  }

  private scrubbed(value: ConnectorObject): ConnectorObject {
    return this.activeScrubber.json(value);
  }
}
