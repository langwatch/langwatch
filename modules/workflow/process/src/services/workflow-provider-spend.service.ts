/**
 * Writes the token usage an engine run's LLM nodes report to the gateway spend ledger (ADR-193).
 * A ledger failure never fails the run: the usage is handed to the worker, which retries it until
 * it lands or ends dead in the outbox. Spec: modules/workflow/specs/workflow-provider-spend.feature
 */
import type { GatewayProviderUsage, GatewayProviderUsageResult } from "@langwatch/gateway-contract";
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

/** Why the run's own write did not land: the ledger's answer, or what it threw. */
type WriteFailure = { status: GatewayProviderUsageResult["status"] } | { error: unknown };

/** The module's own durable hand-off: a command the worker retries through the outbox. */
export interface WorkflowProviderUsageHandOff {
  requestWrite(input: { entry: GatewayProviderUsage }): Promise<void>;
}

/** A retried write the ledger still did not take; thrown so the outbox retries it. */
export class WorkflowProviderUsageNotRecordedError extends Error {
  readonly requestId: string;
  readonly status: GatewayProviderUsageResult["status"];

  constructor({
    requestId,
    status,
  }: {
    requestId: string;
    status: GatewayProviderUsageResult["status"];
  }) {
    super(`The spend ledger answered ${status} for workflow provider usage ${requestId}`);
    this.name = "WorkflowProviderUsageNotRecordedError";
    this.requestId = requestId;
    this.status = status;
  }
}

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

  /** The worker's retry of one handed-off usage: throws until the ledger takes it. */
  async writeHandedOff({ entry }: { entry: GatewayProviderUsage }): Promise<void> {
    const { status } = await this.spend.recordProviderUsage(entry);
    if (status === "recorded") return;
    if (status === "unavailable") {
      this.logger.warn({ ...entry, status }, "workflow provider usage has no ledger to retry on");
      return;
    }
    throw new WorkflowProviderUsageNotRecordedError({ requestId: entry.requestId, status });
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
        await this.recordSyncAnswer({ projectId: input.projectId, body: input.body, text });
        return readAgain(response, text);
      },
    };
  }

  private async recordSyncAnswer(input: {
    projectId: string;
    body: unknown;
    text: string;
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
      }),
    );
  }

  private async record(entries: readonly GatewayProviderUsage[]): Promise<void> {
    for (const entry of entries) {
      let failure: WriteFailure;
      try {
        const { status } = await this.spend.recordProviderUsage(entry);
        if (status === "recorded") continue;
        if (status === "unavailable") {
          // A deployment with no spend pipeline: a fact about the process, not worth a retry.
          this.logger.error(
            { ...entry, status },
            "workflow provider usage not written to the ledger",
          );
          continue;
        }
        failure = { status };
      } catch (error) {
        failure = { error };
      }
      await this.retryLater({ entry, failure });
    }
  }

  /** Hands a failed write to the worker; only a hand-off that fails too is logged and left. */
  private async retryLater({
    entry,
    failure,
  }: {
    entry: GatewayProviderUsage;
    failure: WriteFailure;
  }): Promise<void> {
    try {
      await this.handOff.requestWrite({ entry });
      this.logger.warn(
        { ...entry, ...failure },
        "workflow provider usage handed to the worker to retry",
      );
    } catch (handOffError) {
      this.logger.error(
        { ...entry, ...failure, reason: handOffError },
        "workflow provider usage not written to the ledger",
      );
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
