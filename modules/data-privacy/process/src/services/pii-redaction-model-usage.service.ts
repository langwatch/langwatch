/**
 * How a batch routed to the PII redaction model is accounted for, answered, held or sent to
 * Presidio: the tally or fallback counter and the usage line, from one place.
 * Spec: specs/span-pii-redaction.feature
 */
import {
  batchCharactersOf,
  failureName,
  usageCallOf,
  PII_REDACTION_MODEL_USAGE_MESSAGE,
} from "../rules/pii-redaction-model.rules.ts";
import { usageSizesOf } from "../rules/pii-redaction-outcome.rules.ts";
import type {
  PiiModelMetrics,
  PiiRedactionModelFallbackDetail,
  PiiRedactionModelFallbackReason,
} from "./pii-analysis-metrics-otel.service.ts";
import type { PiiEvaluationModelUsage } from "./pii-evaluation-model.service.ts";
import type {
  PiiRedactionModelRouting,
  PiiRedactionModelRoutingService,
  PiiRoutingRefusal,
  TraceUse,
} from "./pii-redaction-model-routing.service.ts";

/** A routing read that failed, so the batch took the safe path. */
type RoutingWarning = { projectId: string; reason: string };

/** Where the usage line and routing warnings go: the module's logger, or a recorder in a test. */
export type UsageLogger = {
  info(fields: PiiRedactionModelUsage | PiiEvaluationModelUsage, message: string): void;
  warn(
    fields: PiiRedactionModelUsage | PiiEvaluationModelUsage | RoutingWarning,
    message: string,
  ): void;
};

/**
 * The one usage line a batch routed to the model leaves. Counts and ids only: never a text,
 * never a finding's value, never an error message (it may quote the text).
 */
export type PiiRedactionModelUsage = Readonly<{
  organizationId: string;
  projectId: string;
  texts: number;
  characters: number;
  findings: number;
  /** `held`: every text was cleared from an earlier answer, so nothing was sent. */
  outcome: "ok" | "held" | PiiRedactionModelFallbackReason;
  /** From the first call to the end, the waits before further ones included. */
  durationMs: number;
  /** Texts cleared from an earlier answer and not sent (ADR-207 decision 14). */
  held?: number;
  /** A split span only (ADR-207): how many calls it was planned into, sent or not. */
  calls?: number;
  /** Of those, calls answered from earlier piece answers and not sent (ADR-213 v3). */
  heldCalls?: number;
  /** On an error only: the failure's class name. */
  errorName?: string;
  /** The batch's texts held more than 8,000 characters together, held texts included. */
  oversized?: true;
  /** On an `error` or `unplaceable`, or a `busy` span that was shed: which one it was. */
  detail?: PiiRedactionModelFallbackDetail;
  /** The model was tried again after a failure; a fallback's `outcome` is the first try's. */
  retried?: boolean;
  /** When the last retry failed too: its own reason. */
  retryOutcome?: PiiRedactionModelFallbackReason;
}>;

/** Every outcome but an answer: the fallback reasons a usage line can record. */
export type FallbackOutcome = Exclude<PiiRedactionModelUsage["outcome"], "ok" | "held">;

/** A usage line's fields before its outcome is known. */
export type UsageCall = Omit<PiiRedactionModelUsage, "findings" | "outcome" | "durationMs">;

/** A routing's call: a failed read may not have learnt the organization. */
type RoutingCall = Omit<UsageCall, "organizationId"> & { organizationId: string | undefined };

export class PiiRedactionModelUsageService {
  static create(input: {
    metrics: PiiModelMetrics;
    log: UsageLogger;
    routing: Pick<PiiRedactionModelRoutingService, "flagOf" | "routingOf">;
  }): PiiRedactionModelUsageService {
    return new PiiRedactionModelUsageService(input);
  }

  private readonly metrics: PiiModelMetrics;
  private readonly log: UsageLogger;
  private readonly routing: Pick<PiiRedactionModelRoutingService, "flagOf" | "routingOf">;

  private constructor(input: {
    metrics: PiiModelMetrics;
    log: UsageLogger;
    routing: Pick<PiiRedactionModelRoutingService, "flagOf" | "routingOf">;
  }) {
    this.metrics = input.metrics;
    this.log = input.log;
    this.routing = input.routing;
  }

  /** A batch the model answered: its usage line, then the tally with its sizes. */
  answered({
    line,
    findings,
    durationMs,
  }: {
    line: UsageCall;
    findings: number;
    durationMs: number;
  }): void {
    const ok = { ...line, findings, outcome: "ok" as const, durationMs };
    this.log.info(ok, PII_REDACTION_MODEL_USAGE_MESSAGE);
    const sizes = usageSizesOf({ line, outcome: "ok" });
    this.metrics.modelCleared({ organizationId: line.organizationId, outcome: "ok", sizes });
  }

  /** A batch that made no call of ours (only whitespace, or every text held): tally, then line. */
  unsent({ line, outcome }: { line: UsageCall; outcome: "ok" | "held" }): void {
    const sizes = usageSizesOf({ line, outcome });
    this.metrics.modelCleared({ organizationId: line.organizationId, outcome, sizes });
    this.log.info(
      { ...line, findings: 0, outcome, durationMs: 0 },
      PII_REDACTION_MODEL_USAGE_MESSAGE,
    );
  }

  /**
   * The one place a routed batch that went to Presidio is counted and logged: its reason, detail
   * and size on the counter, the same on its usage line, and only a failure's class name.
   */
  fellBack({
    call,
    outcome,
    durationMs = 0,
    detail,
    level = "info",
    error,
  }: {
    call: UsageCall;
    outcome: FallbackOutcome;
    durationMs?: number;
    detail?: PiiRedactionModelFallbackDetail | undefined;
    level?: "info" | "warn";
    error?: unknown;
  }): void {
    const { organizationId, characters } = call;
    this.#count({ outcome, organizationId, detail, characters, call });
    const line = {
      ...call,
      findings: 0,
      outcome,
      durationMs,
      ...(error === undefined ? {} : { errorName: failureName(error) }),
      ...(detail ? { detail } : {}),
    };
    this.log[level](line, PII_REDACTION_MODEL_USAGE_MESSAGE);
  }

  /** Where a batch goes, the model or Presidio, its fallback counted when it was refused. */
  async modelRoutingOf({
    projectId,
    texts,
    characters,
    use = "traces",
  }: {
    projectId: string;
    texts: number;
    characters: number;
    use?: TraceUse;
  }): Promise<
    Readonly<{ kind: "model"; organizationId: string; priced: boolean }> | { kind: "presidio" }
  > {
    const routing = await this.routing.routingOf({ projectId, use });
    if (routing.kind === "model" || routing.kind === "presidio") return routing;
    this.countRefused({ routing, projectId, texts, characters });
    return { kind: "presidio" };
  }

  /** Where a batch goes, uncounted: a caller that sends only parts counts a refusal by those. */
  routingOf(input: { projectId: string; use: TraceUse }): Promise<PiiRedactionModelRouting> {
    return this.routing.routingOf(input);
  }

  /** Counts a batch the routing refused, by the texts and characters the model would have read. */
  countRefused({
    routing,
    projectId,
    texts,
    characters,
  }: {
    routing: PiiRoutingRefusal;
    projectId: string;
    texts: number;
    characters: number;
  }): void {
    const { organizationId } = routing;
    const call = usageCallOf({ organizationId, projectId, texts, characters });
    // Refused routings log their line once a minute; a failed read logged its own warning.
    const line = routing.kind !== "routing_error" && routing.firstInAMinute;
    this.#routingFellBack({ call, outcome: routing.kind, line });
  }

  /**
   * A routing that kept a batch off the model: always counted, with its usage line only when
   * `line` (a refusal's once a minute; a failed read has logged its own warning instead).
   */
  #routingFellBack({
    call,
    outcome,
    line,
  }: {
    call: RoutingCall;
    outcome: "not_licensed" | "not_accepted" | "no_credits" | "financing_capped" | "routing_error";
    line: boolean;
  }): void {
    const { organizationId, characters } = call;
    if (line && organizationId !== undefined) {
      this.fellBack({ call: { ...call, organizationId }, outcome });
      return;
    }
    this.#count({ outcome, organizationId, characters, call });
  }

  /** The fallback counter, and through it the per-day tally when the organization is known. */
  #count({
    outcome,
    organizationId,
    detail,
    characters,
    call,
  }: {
    outcome: FallbackOutcome;
    organizationId: string | undefined;
    detail?: PiiRedactionModelFallbackDetail | undefined;
    characters: number;
    /** The batch as its usage line has it, for the tally's sizes. */
    call: Omit<RoutingCall, "organizationId" | "projectId">;
  }): void {
    const sizes = usageSizesOf({ line: call, outcome });
    this.metrics.modelFellBack(outcome, { organizationId, detail, characters, sizes });
  }

  /**
   * Counts a batch whose policy could not be resolved when its project has the model flag on.
   * Never throws or logs: a failed read leaves it uncounted, and the batch never waits for it.
   */
  async countUnresolvedLevel({
    texts,
    projectId,
  }: {
    texts: readonly string[];
    projectId: string;
  }): Promise<void> {
    try {
      const flag = await this.routing.flagOf({ projectId });
      if (flag.kind === "off") return;
      const characters = batchCharactersOf(texts);
      const { organizationId } = flag;
      const call = usageCallOf({ texts: texts.length, characters });
      this.#count({ outcome: "level_unresolved", organizationId, characters, call });
    } catch {
      // The policy read already failed and was logged; a second warning would add nothing.
    }
  }
}
