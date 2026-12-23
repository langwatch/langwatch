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
import type {
  OtlpAnyValue,
  OtlpKeyValue,
  OtlpResource,
  OtlpSpan,
} from "@langwatch/otlp/trace-request";
import {
  isHeldOutIdentifierAttribute,
  redactAttributeNative,
  redactStringNative,
  reservesModelOrToolName,
} from "@langwatch/redaction/pii";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";

import {
  markPiiAnalysisIncomplete,
  markUnfinishedIncomplete,
  storeAnswered,
  maskSpanNationalIds,
  spanAttributeSetsOf,
} from "../rules/otlp-span-strings.rules.ts";
import {
  type PiiModelScope,
  piiModelScopeOf,
  type ScopedText,
  scopedTextOf,
  UNSCOPED_PII_MODEL,
} from "../rules/pii-model-scope.rules.ts";
import {
  type BudgetedText,
  budgetedTextOf,
  analysisItemOf,
  budgetUsedAfter,
} from "../rules/pii-redaction-budget.rules.ts";
import { spanCallsOf, spanGroupsOf } from "../rules/pii-span-calls.rules.ts";
import { OtlpRecordPiiRedactionService } from "./otlp-record-pii-redaction.service.ts";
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

/**
 * A collected string value with a back-reference for applying the redacted result.
 */
type StringEntry = {
  /** The object containing the string value */
  owner: OtlpAnyValue | { message?: string | null };
  /** The property name on owner that holds the string value */
  field: "stringValue" | "message";
  /** The parts of the value the model reads: the whole value unless a field rule applies */
  scoped: ScopedText;
  /** Each part within the span's budget: the part sent, and whether the rest is cut */
  budgeted: BudgetedText[];
  /** A model, provider or tool name: its name/place findings are dropped */
  isNameExempt: boolean;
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

  private redactKeyValuesNative(
    attributes: OtlpKeyValue[],
    policy: ResolvedDataPrivacy,
    compiled: {
      secrets: readonly RegExp[] | undefined;
      piiExceptions: readonly RegExp[] | undefined;
    },
  ): void {
    for (const attr of attributes) {
      const value = attr.value.stringValue;
      if (typeof value === "string" && value.length > 0) {
        const { text } = redactAttributeNative({
          key: attr.key,
          value,
          policy,
          compiledSecretPatterns: compiled.secrets,
          compiledPiiExceptions: compiled.piiExceptions,
        });
        if (text !== value) {
          attr.value.stringValue = text;
        }
      }
    }
  }

  /**
   * Native in-process pass over every string attribute, event/link attribute, status message,
   * and resource attribute of a span. Runs the secrets scrubber (when enabled) and
   * essential-PII recognizers (when the effective level is essential).
   */
  private applyNativeSpanPass(
    span: OtlpSpan,
    resource: OtlpResource | null,
    policy: ResolvedDataPrivacy,
  ): void {
    if (!this.policy.nativePassActive(policy)) {
      return;
    }

    const compiled = this.policy.compileNativePatterns(policy);
    for (const attrs of spanAttributeSetsOf(span)) {
      this.redactKeyValuesNative(attrs, policy, compiled);
    }

    if (
      span.status?.message != null &&
      typeof span.status.message === "string" &&
      span.status.message.length > 0
    ) {
      const { text } = redactStringNative({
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
      this.redactKeyValuesNative(resource.attributes, policy, compiled);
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

    for (const { span, resource } of spans) this.applyNativeSpanPass(span, resource, native.policy);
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
        const ran = await this.lambdaRedactSpans({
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
        // Strict could not run (no service in dev): the native floor stands, but names and
        // places slip through, so the read path warns instead of implying a full scrub.
        if (!ran && !(await this.deps.isLangevalsConfigured())) {
          for (const { span } of spans) markPiiAnalysisIncomplete(span);
        }
      } catch (error) {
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
   * the spans in as few calls as fit the model's batch size (`spanCallsOf`), each span's key kept.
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
  }): Promise<boolean> {
    const redaction = await this.policy.resolveRedactionOptions({
      piiRedactionLevel,
      entities: lambda?.entities,
      exceptPatterns: lambda?.exceptPatterns,
      projectId: projectId,
      effectivePiiLevel: lambda?.effectivePiiLevel,
      readAround: lambda?.readAround,
      levelUnresolved,
    });
    // Skipped (disabled, or no service outside production): the caller marks a strict pass.
    if (redaction.kind === "skip_redaction") return false;
    const { options } = redaction;

    const collected = spans.map(({ span, resource }) => {
      const entries = this.collectSpanEntries(span, resource, lambda?.scope ?? UNSCOPED_PII_MODEL);
      const recordKey = `${span.traceId}:${span.spanId}`;
      const sent = entries.flatMap((entry) =>
        entry.budgeted.flatMap((budgeted, index) => {
          if (budgeted.sent.length === 0) return [];
          const { isNameExempt } = entry;
          const field = entry.scoped.fields[index];
          const item = { ...analysisItemOf({ budgeted, isNameExempt, field }), recordKey };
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
    for (const call of callsOf({ sent, options })) {
      try {
        await this.clearSpanCall({ call, options, cleared });
        store(call);
      } catch (error) {
        if (!keepGoing) throw error;
        failures.push(error);
      }
    }
    if (failures.length > 0) throw failures[0];

    return true;
  }

  /** One analysis call of spans' texts; one span's call is billed under its own record key. */
  private async clearSpanCall({
    call,
    options,
    cleared,
  }: {
    call: readonly { budgeted: BudgetedText; item: PiiAnalysisItem }[];
    options: PIICheckOptions;
    cleared: Map<BudgetedText, string | null>;
  }): Promise<void> {
    const recordKeys = new Set(call.map(({ item }) => item.recordKey));
    const results = await this.policy.clearBatch(
      call.map(({ item }) => item),
      recordKeys.size === 1 ? { ...options, recordKey: [...recordKeys][0] } : options,
    );
    call.forEach(({ budgeted }, i) => cleared.set(budgeted, results[i] ?? null));
  }

  /**
   * Every string this span offers the analysis, budgeted in order: attribute sets first, then
   * the status message, then the resource. A value past the span's limit keeps its head.
   */
  private collectSpanEntries(
    span: OtlpSpan,
    resource: OtlpResource | null,
    scope: PiiModelScope,
  ): StringEntry[] {
    const entries: StringEntry[] = [];
    const used = { characters: 0 };

    for (const attrs of spanAttributeSetsOf(span)) {
      this.collectStringEntries({ attributes: attrs, entries, used, scope });
    }

    if (
      span.status?.message != null &&
      typeof span.status.message === "string" &&
      span.status.message.length > 0
    ) {
      entries.push(
        this.budgetedEntry({
          owner: span.status,
          field: "message",
          scoped: scopedTextOf({ key: null, value: span.status.message, scope }),
          isNameExempt: false,
          used,
        }),
      );
    }

    if (resource?.attributes) {
      this.collectStringEntries({ attributes: resource.attributes, entries, used, scope });
    }

    return entries;
  }

  /** Each part of one value within what is left of the span's budget, which a cut part uses up. */
  private budgetedEntry({
    owner,
    field,
    scoped,
    isNameExempt,
    used,
  }: Omit<StringEntry, "budgeted"> & { used: { characters: number } }): StringEntry {
    const budget = this.deps.piiRedactionMaxAttributeLength;
    const budgeted = scoped.pieces.map((text) => {
      const piece = budgetedTextOf({ text, used: used.characters, budget });
      used.characters = budgetUsedAfter({ budgeted: piece, used: used.characters, budget });
      return piece;
    });
    return { owner, field, scoped, budgeted, isNameExempt };
  }

  /** Collects a set's string attribute values, identifiers held out, within the span's budget. */
  private collectStringEntries({
    attributes,
    entries,
    used,
    scope,
  }: {
    attributes: OtlpKeyValue[];
    entries: StringEntry[];
    used: { characters: number };
    scope: PiiModelScope;
  }): void {
    for (const attr of attributes) {
      const value = attr.value.stringValue;
      if (value === undefined || value === null || value.length === 0) continue;
      if (isHeldOutIdentifierAttribute({ key: attr.key, value })) continue;

      const scoped = scopedTextOf({ key: attr.key, value, scope });
      entries.push(
        this.budgetedEntry({
          owner: attr.value,
          field: "stringValue",
          scoped,
          isNameExempt: scoped.whole && reservesModelOrToolName({ key: attr.key, value }),
          used,
        }),
      );
    }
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

/** The batch's analysis calls; around patterns one, so a name found in one span hides in all. */
function callsOf<Sent extends { item: PiiAnalysisItem }>({
  sent,
  options,
}: {
  sent: readonly (readonly Sent[])[];
  options: PIICheckOptions;
}): Sent[][] {
  if (options.readAround?.mode !== "redact") return spanCallsOf(sent);
  const all = sent.flat();
  return all.length === 0 ? [] : [all];
}
