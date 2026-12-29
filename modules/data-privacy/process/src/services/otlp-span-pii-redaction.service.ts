/**
 * PII redaction over an OTLP span, harvested for a process composed from packages.
 * BYTE-FAITHFUL, SPAN HALF ONLY.
 */

import type {
  PiiLevel,
  PiiReadAround,
  ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { TenantId } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import type { OtlpResource, OtlpSpan } from "@langwatch/otlp/trace-request";
import { redactStringInTurns } from "@langwatch/redaction/pii";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";

import { spanEntriesOf } from "../rules/otlp-span-entries.rules.ts";
import {
  markPiiAnalysisIncomplete,
  markUnfinishedIncomplete,
  redactKeyValuesNative,
  storeAnswered,
  maskSpanNationalIds,
  spanAttributeSetsOf,
} from "../rules/otlp-span-strings.rules.ts";
import {
  type PiiModelScope,
  piiModelScopeOf,
  UNSCOPED_PII_MODEL,
} from "../rules/pii-model-scope.rules.ts";
import { type BudgetedText, analysisItemOf } from "../rules/pii-redaction-budget.rules.ts";
import { analysisCallsOf, spanGroupsOf } from "../rules/pii-span-calls.rules.ts";
import { OtlpRecordPiiRedactionService } from "./otlp-record-pii-redaction.service.ts";
import { PiiCheckStoppedError } from "./pii-redaction-model.service.ts";
import {
  DEFAULT_PII_REDACTION_MAX_ATTRIBUTE_LENGTH,
  type OtlpSpanPiiRedactionServiceDependencies,
  type PIICheckOptions,
  type PiiAnalysisItem,
  PiiRedactionPolicyService,
} from "./pii-redaction-policy.service.ts";

/** One span to redact in place, at the level its ingest resolved. */
type SpanToRedact = {
  span: OtlpSpan;
  resource: OtlpResource | null;
  piiRedactionLevel: PIIRedactionLevel;
};

export class OtlpSpanPiiRedactionService {
  static create(deps: OtlpSpanPiiRedactionServiceDependencies): OtlpSpanPiiRedactionService {
    return new OtlpSpanPiiRedactionService(deps);
  }

  private readonly deps: OtlpSpanPiiRedactionServiceDependencies;
  private readonly policy: PiiRedactionPolicyService;
  private readonly records: OtlpRecordPiiRedactionService;
  private readonly logger = createLogger("langwatch:trace-processing:span-pii-redaction-service");

  private constructor(deps: OtlpSpanPiiRedactionServiceDependencies) {
    const merged = { ...deps };
    const maxLen = merged.piiRedactionMaxAttributeLength;
    merged.piiRedactionMaxAttributeLength =
      Number.isFinite(maxLen) && maxLen >= 0
        ? Math.floor(maxLen)
        : DEFAULT_PII_REDACTION_MAX_ATTRIBUTE_LENGTH;
    this.deps = merged;
    this.policy = PiiRedactionPolicyService.create(merged);
    this.records = OtlpRecordPiiRedactionService.create({ deps: merged, policy: this.policy });
  }

  /**
   * Native in-process pass over every string attribute, event/link attribute, status message,
   * and resource attribute of a span. Runs the secrets scrubber (when enabled) and
   * essential-PII recognizers (when the effective level is essential).
   */
  private async applyNativeSpanPass(
    span: OtlpSpan,
    resource: OtlpResource | null,
    policy: ResolvedDataPrivacy,
  ): Promise<void> {
    if (!this.policy.nativePassActive(policy)) {
      return;
    }

    const compiled = this.policy.compileNativePatterns(policy);
    for (const attrs of spanAttributeSetsOf(span)) {
      await redactKeyValuesNative({ attributes: attrs, policy, compiled });
    }

    if (
      span.status?.message != null &&
      typeof span.status.message === "string" &&
      span.status.message.length > 0
    ) {
      const { text } = await redactStringInTurns({
        text: span.status.message,
        policy,
        compiledSecretPatterns: compiled.secrets,
        compiledPiiExceptions: compiled.piiExceptions,
      });
      if (text !== span.status.message) {
        span.status.message = text;
      }
    }

    if (resource?.attributes) {
      await redactKeyValuesNative({ attributes: resource.attributes, policy, compiled });
    }
  }

  /**
   * Redacts the span + resource in place. Native secrets + essential PII run in-process when a
   * policy is resolvable for the tenant; the strict level and any custom level that selected
   * analysis-service identifiers escalate to the batch for those.
   */
  async redactSpan({
    span,
    resource,
    piiRedactionLevel,
    tenantId,
  }: {
    span: OtlpSpan;
    resource: OtlpResource | null;
    piiRedactionLevel: PIIRedactionLevel;
    tenantId?: TenantId;
  }): Promise<void> {
    await this.redactSpans({ spans: [{ span, resource, piiRedactionLevel }], tenantId });
  }

  /**
   * Redacts one tenant's spans in place, as `redactSpan` does each. Spans at one level share their
   * analysis calls, so a coalesced batch of a trace's spans reaches the model as one call.
   */
  async redactSpans({
    spans,
    tenantId,
  }: {
    spans: readonly SpanToRedact[];
    tenantId?: TenantId | undefined;
  }): Promise<void> {
    for (const group of spanGroupsOf(spans)) {
      await this.redactSpansAtLevel({ ...group, tenantId });
    }
  }

  private async redactSpansAtLevel({
    spans,
    piiRedactionLevel,
    tenantId,
  }: {
    spans: readonly SpanToRedact[];
    piiRedactionLevel: PIIRedactionLevel;
    tenantId?: TenantId | undefined;
  }): Promise<void> {
    const native = await this.policy.resolveNativeContext(tenantId, piiRedactionLevel);
    if (native.kind === "analysis") {
      if (native.nationalIdFloor) {
        for (const { span, resource } of spans) maskSpanNationalIds(span, resource);
      }
      await this.lambdaRedactSpans({
        spans,
        piiRedactionLevel,
        projectId: tenantId,
        levelUnresolved: native.levelUnresolved,
      });

      return;
    }

    for (const { span, resource } of spans) {
      await this.applyNativeSpanPass(span, resource, native.policy);
    }
    await this.escalateAfterNative({ spans, policy: native.policy, level: native.level, tenantId });
  }

  /** The strict escalation after the native floor, when the policy asks for analysed ones. */
  private async escalateAfterNative({
    spans,
    policy,
    level,
    tenantId,
  }: {
    spans: readonly SpanToRedact[];
    policy: ResolvedDataPrivacy;
    level: PiiLevel;
    tenantId?: TenantId | undefined;
  }): Promise<void> {
    const lambda = this.policy.deriveLambdaAfterNative(policy);
    if (lambda) {
      const finished = new Set<OtlpSpan>();
      try {
        await this.lambdaRedactSpans({
          spans,
          piiRedactionLevel: "STRICT",
          lambda: {
            entities: lambda.entities,
            exceptPatterns: lambda.exceptPatterns,
            effectivePiiLevel: level,
            readAround: lambda.readAround,
            scope: piiModelScopeOf(policy.pii),
          },
          projectId: tenantId,
          finished,
          keepGoing: !this.deps.isProduction,
        });
      } catch (error) {
        // Stopped on purpose: stored with the native floor, and marked so it can be found.
        if (error instanceof PiiCheckStoppedError) {
          markUnfinishedIncomplete({ spans, finished });
          return;
        }
        // Production enforces the service: rethrow so names are never stored. Elsewhere the
        // native floor stands and unfinished spans are marked, so the gap is visible.
        if (this.deps.isProduction) {
          throw error;
        }

        this.logger.warn(
          { error },
          "strict PII analysis service unavailable; native floor stands, marking span as incomplete",
        );
        markUnfinishedIncomplete({ spans, finished });
      }
    }
  }

  /**
   * The analysis-service batch path for spans: collects every string value of each span
   * (attributes, events, links, status message, resource), each within its own budget, and sends
   * the spans in as few calls as fit the model's batch (`analysisCallsOf`), each span's key kept.
   */
  private async lambdaRedactSpans({
    spans,
    piiRedactionLevel,
    lambda,
    projectId,
    levelUnresolved,
    finished = new Set<OtlpSpan>(),
    keepGoing = false,
  }: {
    spans: readonly SpanToRedact[];
    piiRedactionLevel: PIIRedactionLevel;
    projectId?: string | undefined;
    levelUnresolved?: true | undefined;
    /** Filled with each span as its call answers, so a later failed call leaves it redacted. */
    finished?: Set<OtlpSpan>;
    /** Tries every call before rethrowing the first failure, where the caller marks and stores. */
    keepGoing?: boolean;
    lambda?: {
      entities?: readonly string[];
      exceptPatterns?: readonly string[];
      effectivePiiLevel?: PiiLevel;
      readAround?: PiiReadAround | undefined;
      scope?: PiiModelScope;
    };
  }): Promise<void> {
    const redaction = await this.policy.resolveRedactionOptions({
      piiRedactionLevel,
      entities: lambda?.entities,
      exceptPatterns: lambda?.exceptPatterns,
      projectId: projectId,
      effectivePiiLevel: lambda?.effectivePiiLevel,
      readAround: lambda?.readAround,
      levelUnresolved,
    });
    if (redaction.kind === "skip_redaction") {
      if (redaction.leavesNames) markUnfinishedIncomplete({ spans, finished });
      return;
    }
    const { options } = redaction;

    const collected = spans.map(({ span, resource }) => {
      const entries = spanEntriesOf({
        span,
        resource,
        budget: this.deps.piiRedactionMaxAttributeLength,
        scope: lambda?.scope ?? UNSCOPED_PII_MODEL,
        isPolicyUnread: levelUnresolved === true,
        readsNested: lambda !== undefined,
      });
      const recordKey = `${span.traceId}:${span.spanId}`;
      const sent = entries.flatMap((entry) =>
        entry.budgeted.flatMap((budgeted, index) => {
          if (budgeted.sent.length === 0) return [];
          const { isNameExempt } = entry;
          const { attributeName } = entry.scoped;
          const field = entry.scoped.fields[index];
          const item = {
            ...analysisItemOf({ budgeted, isNameExempt, field, attributeName }),
            recordKey,
          };
          return [{ budgeted, item }];
        }),
      );
      return { span, entries, sent: sent.map((each) => ({ ...each, span })) };
    });

    const cleared = new Map<BudgetedText, string | null>();
    const store = (done: readonly { span: OtlpSpan }[]) =>
      storeAnswered({ collected, done: new Set(done.map(({ span }) => span)), cleared, finished });
    store(collected.filter(({ sent }) => sent.length === 0));
    const failures: unknown[] = [];
    const sent = collected.map((each) => each.sent);
    this.policy.countAroundPatterns(
      sent.flat().map(({ item }) => item),
      options,
    );
    for (const call of analysisCallsOf({
      spans: sent,
      together: options.readAround?.mode === "redact",
    })) {
      try {
        await this.clearSpanCall({ call, options, cleared });
        store(call);
      } catch (error) {
        if (!keepGoing) throw error;
        failures.push(error);
      }
    }
    if (failures.length > 0) throw failures[0];
  }

  /** One analysis call of spans' texts; one span's call is billed under its own record key. */
  private async clearSpanCall({
    call,
    options,
    cleared,
  }: {
    call: readonly { budgeted: BudgetedText; item: PiiAnalysisItem; span: OtlpSpan }[];
    options: PIICheckOptions;
    cleared: Map<BudgetedText, string | null>;
  }): Promise<void> {
    const recordKeys = new Set(call.map(({ item }) => item.recordKey));
    const { texts, mayHoldNames } = await this.policy.clearBatch(
      call.map(({ item }) => item),
      recordKeys.size === 1 ? { ...options, recordKey: [...recordKeys][0] } : options,
    );
    call.forEach(({ budgeted }, i) => cleared.set(budgeted, texts[i] ?? null));
    if (!mayHoldNames) return;
    for (const span of new Set(call.map((each) => each.span))) markPiiAnalysisIncomplete(span);
  }

  /**
   * Redacts the body + attributes of a log record in place. Native secrets +
   * essential PII run in-process when a policy is resolvable; strict still uses
   * the analysis-service batch; the no-policy path keeps the legacy behavior.
   */
  async redactLog(
    log: {
      body: string;
      attributes: Record<string, string>;
      resourceAttributes: Record<string, string>;
      /**
       * The real OTLP attribute name behind each key of `attributes`, where the two differ.
       */
      attributeNames?: Record<string, string>;

      /** The record's own key; see `DataPrivacyLogRecord.recordKey`. */
      recordKey?: string;
    },
    piiRedactionLevel: PIIRedactionLevel,
    tenantId?: TenantId,
  ): Promise<void> {
    await this.records.redactLog(log, piiRedactionLevel, tenantId);
  }

  /**
   * Redacts metric + resource attributes in place. Metric values are numeric;
   * only the string attributes carry user content. Native secrets + essential
   * PII run in-process when a policy is resolvable; strict uses the batch.
   */
  async redactMetricAttributes(
    metric: {
      attributes: Record<string, string>;
      resourceAttributes: Record<string, string>;
      attributeNames?: Record<string, string>;
      /** The point's own key; see `DataPrivacyMetricAttributes.recordKey`. */
      recordKey?: string;
    },
    piiRedactionLevel: PIIRedactionLevel,
    tenantId?: TenantId,
  ): Promise<void> {
    await this.records.redactMetricAttributes(metric, piiRedactionLevel, tenantId);
  }
}
