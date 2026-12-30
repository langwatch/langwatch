/**
 * Writes LLM node usage to the gateway spend ledger (ADR-193). A throw never fails the run: the
 * usage goes to the worker, which retries it until it lands or ends dead in the outbox.
 * Spec: modules/workflow/specs/workflow-provider-spend.feature
 */
import type { GatewayProviderUsage } from "@langwatch/gateway-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";
import type { StudioClientEvent, StudioServerEvent } from "@langwatch/workflow-contract";

import type { WorkflowNlpDispatchResponse, WorkflowNlpRuntime } from "../app/workflow.app.ts";
import type { WorkflowProviderSpend } from "../channels/workflow.channels.ts";
import {
  workflowIdOfEvent,
  workflowUsagesOfStreamEvent,
  workflowUsagesOfSyncResult,
} from "../rules/workflow-provider-usage.rules.ts";

const defaultLogger = createLogger("langwatch:workflows:provider-spend");

/** The module's own durable hand-off: a command the worker retries through the outbox. */
export interface WorkflowProviderUsageHandOff {
  requestWrite(input: { entry: GatewayProviderUsage }): Promise<void>;
}

const NOT_WRITTEN = "workflow provider usage not written to the ledger";

/** One streaming run's meter: sees every engine event, settles once the stream ends. */
export interface WorkflowStreamMeter {
  observe(event: StudioServerEvent): void;
  /** Resolves when every write it started has answered; never rejects. */
  settle(): Promise<void>;
}

export class WorkflowProviderSpendService {
  static create(input: {
    spend: WorkflowProviderSpend;
    handOff: WorkflowProviderUsageHandOff;
    logger?: Logger;
  }): WorkflowProviderSpendService {
    return new WorkflowProviderSpendService(
      input.spend,
      input.handOff,
      input.logger ?? defaultLogger,
    );
  }

  private constructor(
    private readonly spend: WorkflowProviderSpend,
    private readonly handOff: WorkflowProviderUsageHandOff,
    private readonly logger: Logger,
  ) {}

  /** The worker's retry of one handed-off usage: a throw is retried by the outbox. */
  async writeHandedOff({ entry }: { entry: GatewayProviderUsage }): Promise<void> {
    const { status } = await this.spend.recordProviderUsage(entry);
    if (status !== "recorded") this.logger.error({ ...entry, status }, NOT_WRITTEN);
  }

  /** Meters one studio stream; only node and row events carry usage, each once. */
  meterStream(input: { projectId: string; event: StudioClientEvent }): WorkflowStreamMeter {
    const workflowId = workflowIdOfEvent(input.event);
    const writes: Promise<void>[] = [];
    return {
      observe: (event) => {
        const entries = workflowUsagesOfStreamEvent({
          event,
          projectId: input.projectId,
          workflowId,
          occurredAt: nowInstant().epochMilliseconds,
        });
        if (entries.length > 0) writes.push(this.record(entries));
      },
      settle: async () => {
        await Promise.all(writes);
      },
    };
  }

  /** The engine's synchronous door, with every answered run's usage written once. */
  meteredRuntime(inner: WorkflowNlpRuntime): WorkflowNlpRuntime {
    return {
      dispatch: async (input) => {
        const response = await inner.dispatch(input);
        if (!response.ok) return response;
        const text = await response.text();
        const { projectId, body, onlineEvaluation } = input;
        await this.recordSyncAnswer({ projectId, body, text, onlineEvaluation });
        return readAgain(response, text);
      },
    };
  }

  private async recordSyncAnswer(input: {
    projectId: string;
    body: unknown;
    text: string;
    onlineEvaluation: GatewayProviderUsage["onlineEvaluation"];
  }): Promise<void> {
    let result: unknown;
    try {
      result = JSON.parse(input.text);
    } catch {
      return;
    }
    await this.record(
      workflowUsagesOfSyncResult({
        result,
        projectId: input.projectId,
        workflowId: workflowIdOfEvent(input.body),
        occurredAt: nowInstant().epochMilliseconds,
        onlineEvaluation: input.onlineEvaluation,
      }),
    );
  }

  private async record(entries: readonly GatewayProviderUsage[]): Promise<void> {
    for (const entry of entries) {
      try {
        const { status } = await this.spend.recordProviderUsage(entry);
        // No spend pipeline, or a project with no team to bill: no retry can change either.
        if (status !== "recorded") this.logger.error({ ...entry, status }, NOT_WRITTEN);
      } catch (error) {
        await this.retryLater({ entry, error });
      }
    }
  }

  /** Hands a failed write to the worker; only a hand-off that fails too is logged and left. */
  private async retryLater({
    entry,
    error,
  }: {
    entry: GatewayProviderUsage;
    error: unknown;
  }): Promise<void> {
    try {
      await this.handOff.requestWrite({ entry });
      this.logger.warn(
        { ...entry, error },
        "workflow provider usage handed to the worker to retry",
      );
    } catch (handOffError) {
      this.logger.error({ ...entry, error, reason: handOffError }, NOT_WRITTEN);
    }
  }
}

/** The same answer, its body already read, readable once more by its caller. */
function readAgain(
  response: WorkflowNlpDispatchResponse,
  text: string,
): WorkflowNlpDispatchResponse {
  return {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    json: () => Promise.resolve(JSON.parse(text) as unknown),
    text: () => Promise.resolve(text),
  };
}
