/**
 * PII redaction over an OTLP span: the native pass in process, then the PII model for Strict and
 * for a custom level's model-only identifiers. The log and metric half composes the same policy.
 */

import type { ResolvedDataPrivacy } from "@langwatch/data-privacy-contract";
import { PRIVACY_PII_INCOMPLETE_MARKER_ATTR } from "@langwatch/data-privacy-contract";
import type { TenantId } from "@langwatch/eventing";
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
  type BudgetedText,
  budgetedTextOf,
  storedTextOf,
} from "../rules/pii-redaction-budget.rules.ts";
import { OtlpRecordPiiRedactionService } from "./otlp-record-pii-redaction.service.ts";
import {
  DEFAULT_PII_REDACTION_MAX_ATTRIBUTE_LENGTH,
  type OtlpSpanPiiRedactionServiceDependencies,
  PiiRedactionPolicyService,
} from "./pii-redaction-policy.service.ts";

/**
 * A collected string value with a back-reference for applying the redacted result.
 */
type StringEntry = {
  /** The object containing the string value */
  owner: OtlpAnyValue | { message?: string | null };
  /** The property name on owner that holds the string value */
  field: "stringValue" | "message";
  /** The value within the span's budget: the part sent, and whether the rest is cut */
  budgeted: BudgetedText;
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
    for (const attrs of this.collectAllAttributeSets(span)) {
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
   * Redacts the span + resource in place. Native secrets + essential PII run in-process; the
   * strict level and a custom level that selected model-only identifiers then go to the PII
   * model. A model that cannot answer throws, so the step is retried and nothing is stored.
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
    const native = await this.policy.resolveNativeContext(tenantId, piiRedactionLevel);
    this.applyNativeSpanPass(span, resource, native.policy);
    const modelPass = this.policy.deriveModelPassAfterNative(native.policy);
    if (!modelPass) return;

    const ran = await this.modelRedactSpan({
      span,
      resource,
      entities: modelPass.entities,
      projectId: tenantId,
    });
    // Outside production with no model, the native floor stands and the read path warns that
    // names and places may remain.
    if (ran === "not_configured") this.markPiiAnalysisIncomplete(span);
  }

  /**
   * Stamp the marker that records an incomplete strict redaction (idempotent),
   * so the read path can surface it. Names/locations may remain in the content.
   */
  private markPiiAnalysisIncomplete(span: OtlpSpan): void {
    if (span.attributes.some((a) => a.key === PRIVACY_PII_INCOMPLETE_MARKER_ATTR)) {
      return;
    }

    span.attributes.push({
      key: PRIVACY_PII_INCOMPLETE_MARKER_ATTR,
      value: { stringValue: "strict" },
    });
  }

  /**
   * The model pass for spans: every string value of the span's attributes, events, links,
   * status message and resource, in one batch, within the span's character budget. A value past
   * the budget keeps its redacted head and the truncation marker in place of the rest.
   */
  private async modelRedactSpan({
    span,
    resource,
    entities,
    projectId,
  }: {
    span: OtlpSpan;
    resource: OtlpResource | null;
    entities?: readonly string[] | undefined;
    projectId?: string | undefined;
  }): Promise<"ran" | "kill_switch" | "not_configured"> {
    const redaction = await this.policy.resolveRedactionOptions({ entities, projectId });
    if (redaction.kind === "skip_redaction") return redaction.reason;

    const entries = this.collectSpanEntries(span, resource);
    const sent = entries.filter((entry) => entry.budgeted.sent.length > 0);
    const results =
      sent.length === 0
        ? []
        : await this.policy.clearBatch(
            sent.map((entry) => ({ text: entry.budgeted.sent, isNameExempt: entry.isNameExempt })),
            { ...redaction.options, recordKey: `${span.traceId}:${span.spanId}` },
          );
    const cleared = new Map(sent.map((entry, i) => [entry, results[i] ?? null]));
    for (const entry of entries) {
      const stored = storedTextOf({ budgeted: entry.budgeted, cleared: cleared.get(entry) });
      (entry.owner as Record<string, unknown>)[entry.field] = stored;
    }

    return "ran";
  }

  /**
   * Every string this span offers the model, budgeted in order: attribute sets first, then the
   * status message, then the resource.
   */
  private collectSpanEntries(span: OtlpSpan, resource: OtlpResource | null): StringEntry[] {
    const entries: StringEntry[] = [];
    const used = { characters: 0 };

    for (const attrs of this.collectAllAttributeSets(span)) {
      this.collectStringEntries(attrs, entries, used);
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
          text: span.status.message,
          isNameExempt: false,
          used,
        }),
      );
    }

    if (resource?.attributes) {
      this.collectStringEntries(resource.attributes, entries, used);
    }

    return entries;
  }

  /** One value within what is left of the span's budget; `used` advances by what is sent. */
  private budgetedEntry({
    owner,
    field,
    text,
    isNameExempt,
    used,
  }: Omit<StringEntry, "budgeted"> & { text: string; used: { characters: number } }): StringEntry {
    const budgeted = budgetedTextOf({
      text,
      used: used.characters,
      budget: this.deps.piiRedactionMaxAttributeLength,
    });
    used.characters += budgeted.sent.length;
    return { owner, field, budgeted, isNameExempt };
  }

  private collectAllAttributeSets(span: OtlpSpan): OtlpKeyValue[][] {
    return [
      span.attributes,
      ...span.events.map((e) => e.attributes),
      ...span.links.map((l) => l.attributes),
    ];
  }

  /** Collects a set's string attribute values, identifiers held out, within the span's budget. */
  private collectStringEntries(
    attributes: OtlpKeyValue[],
    entries: StringEntry[],
    used: { characters: number },
  ): void {
    for (const attr of attributes) {
      const value = attr.value.stringValue;
      if (value === undefined || value === null || value.length === 0) continue;
      if (isHeldOutIdentifierAttribute({ key: attr.key, value })) continue;

      entries.push(
        this.budgetedEntry({
          owner: attr.value,
          field: "stringValue",
          text: value,
          isNameExempt: reservesModelOrToolName({ key: attr.key, value }),
          used,
        }),
      );
    }
  }

  /**
   * Redacts the body + attributes of a log record in place: the native pass, then the PII model
   * for Strict and a custom level's model-only identifiers.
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
   * only the string attributes carry user content: the native pass, then the PII model.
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
