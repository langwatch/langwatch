/**
 * PII redaction over the flattened OTLP record shapes: log records and metric attributes.
 * The span half lives in `otlp-span-pii-redaction.service.ts`, which composes this one.
 */

import type { ResolvedDataPrivacy } from "@langwatch/data-privacy-contract";
import type { TenantId } from "@langwatch/eventing";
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
import type {
  OtlpSpanPiiRedactionServiceDependencies,
  PiiAnalysisItem,
  PIICheckOptions,
  PiiRedactionPolicyService,
} from "./pii-redaction-policy.service.ts";

/**
 * Accumulator used by the record-shaped redaction paths (logs, metrics): each value within the
 * record's character budget, in order, with its write-back.
 */
type RedactionBatch = {
  entries: { budgeted: BudgetedText; isNameExempt: boolean; write: (stored: string) => void }[];
  push: (entry: { value: string; isNameExempt: boolean; write: (stored: string) => void }) => void;
};

export class OtlpRecordPiiRedactionService {
  static create(options: {
    deps: OtlpSpanPiiRedactionServiceDependencies;
    policy: PiiRedactionPolicyService;
  }): OtlpRecordPiiRedactionService {
    return new OtlpRecordPiiRedactionService(options.deps, options.policy);
  }

  private constructor(
    private readonly deps: OtlpSpanPiiRedactionServiceDependencies,
    private readonly policy: PiiRedactionPolicyService,
  ) {}

  /**
   * `record` may be keyed by an addressing path rather than by the attribute name (the log and
   * metric pipelines flatten a decoded OTLP tree into one).
   */
  private redactRecordNative({
    record,
    policy,
    compiled,
    attributeNames,
  }: {
    record: Record<string, string>;
    policy: ResolvedDataPrivacy;
    compiled: {
      secrets: readonly RegExp[] | undefined;
      piiExceptions: readonly RegExp[] | undefined;
    };
    attributeNames?: Record<string, string>;
  }): void {
    for (const key of Object.keys(record)) {
      const value = record[key];
      if (value && value.length > 0) {
        const { text } = redactAttributeNative({
          key: attributeNames?.[key] ?? key,
          value,
          policy,
          compiledSecretPatterns: compiled.secrets,
          compiledPiiExceptions: compiled.piiExceptions,
        });
        if (text !== value) {
          record[key] = text;
        }
      }
    }
  }

  /** Native pass over a log record's body + attribute records. */
  private applyNativeLogPass(
    log: {
      body: string;
      attributes: Record<string, string>;
      resourceAttributes: Record<string, string>;
      attributeNames?: Record<string, string>;
    },
    policy: ResolvedDataPrivacy,
  ): void {
    if (!this.policy.nativePassActive(policy)) {
      return;
    }

    const compiled = this.policy.compileNativePatterns(policy);
    if (log.body) {
      const { text } = redactStringNative({
        text: log.body,
        policy,
        compiledSecretPatterns: compiled.secrets,
        compiledPiiExceptions: compiled.piiExceptions,
      });
      if (text !== log.body) {
        log.body = text;
      }
    }

    this.redactRecordNative({
      record: log.attributes,
      policy,
      compiled,
      attributeNames: log.attributeNames,
    });
    this.redactRecordNative({
      record: log.resourceAttributes,
      policy,
      compiled,
    });
  }

  /**
   * Redacts the body + attributes of a log record in place: the native pass, then the PII model
   * for Strict and a custom level's model-only identifiers. A model failure throws.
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
    const native = await this.policy.resolveNativeContext(tenantId, piiRedactionLevel);
    this.applyNativeLogPass(log, native.policy);
    const modelPass = this.policy.deriveModelPassAfterNative(native.policy);
    if (!modelPass) return;

    const redaction = await this.policy.resolveRedactionOptions({
      entities: modelPass.entities,
      projectId: tenantId,
    });
    if (redaction.kind === "skip_redaction") return;

    const batch = this.createRedactionBatch();
    // The body is free text, not an attribute value, so no hold-out applies:
    // an identifier written in a sentence sits next to content that may well
    // hold personal data.
    if (log.body) {
      batch.push({
        value: log.body,
        isNameExempt: false,
        write: (stored) => {
          log.body = stored;
        },
      });
    }

    this.collectRecordEntries(batch, log.attributes, log.attributeNames);
    this.collectRecordEntries(batch, log.resourceAttributes);

    await this.applyRedactionBatch(batch, redaction.options, log.recordKey);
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
    const native = await this.policy.resolveNativeContext(tenantId, piiRedactionLevel);
    if (this.policy.nativePassActive(native.policy)) {
      const compiled = this.policy.compileNativePatterns(native.policy);
      this.redactRecordNative({
        record: metric.attributes,
        policy: native.policy,
        compiled,
        attributeNames: metric.attributeNames,
      });
      this.redactRecordNative({
        record: metric.resourceAttributes,
        policy: native.policy,
        compiled,
      });
    }

    const modelPass = this.policy.deriveModelPassAfterNative(native.policy);
    if (!modelPass) return;

    const redaction = await this.policy.resolveRedactionOptions({
      entities: modelPass.entities,
      projectId: tenantId,
    });
    if (redaction.kind === "skip_redaction") return;

    const batch = this.createRedactionBatch();
    this.collectRecordEntries(batch, metric.attributes, metric.attributeNames);
    this.collectRecordEntries(batch, metric.resourceAttributes);

    await this.applyRedactionBatch(batch, redaction.options, metric.recordKey);
  }

  private createRedactionBatch(): RedactionBatch {
    const entries: RedactionBatch["entries"] = [];
    const budget = this.deps.piiRedactionMaxAttributeLength;
    const state = { used: 0 };

    return {
      entries,
      push({ value, isNameExempt, write }) {
        const budgeted = budgetedTextOf({ text: value, used: state.used, budget });
        state.used += budgeted.sent.length;
        entries.push({ budgeted, isNameExempt, write });
      },
    };
  }

  /**
   * The log/metric counterpart of the span half's identifier hold-out.
   * `attributeNames` restores the real name for a path-keyed record —
   * `attributes` only, never `resourceAttributes`, which is keyed by its own names already.
   */
  private collectRecordEntries(
    batch: RedactionBatch,
    record: Record<string, string>,
    attributeNames?: Record<string, string>,
  ): void {
    for (const key of Object.keys(record)) {
      const value = record[key];
      if (!value) continue;
      const name = attributeNames?.[key] ?? key;
      if (isHeldOutIdentifierAttribute({ key: name, value })) continue;
      batch.push({
        value,
        isNameExempt: reservesModelOrToolName({ key: name, value }),
        write: (stored) => {
          record[key] = stored;
        },
      });
    }
  }

  /**
   * `recordKey` names the log record or metric point, so the same text sent again in another
   * record is priced as another model call rather than folded into the first (ADR-201). A value
   * past the record's budget keeps its redacted head and the truncation marker.
   */
  private async applyRedactionBatch(
    batch: RedactionBatch,
    options: PIICheckOptions,
    recordKey: string | undefined,
  ): Promise<void> {
    const sent = batch.entries.filter((entry) => entry.budgeted.sent.length > 0);
    const items: PiiAnalysisItem[] = sent.map((entry) => ({
      text: entry.budgeted.sent,
      isNameExempt: entry.isNameExempt,
    }));
    const results =
      items.length === 0
        ? []
        : await this.policy.clearBatch(
            items,
            recordKey === undefined ? options : { ...options, recordKey },
          );
    const cleared = new Map(sent.map((entry, i) => [entry, results[i] ?? null]));

    for (const entry of batch.entries) {
      const result = cleared.get(entry);
      if (result == null && !entry.budgeted.truncated) continue;
      entry.write(storedTextOf({ budgeted: entry.budgeted, cleared: result }));
    }
  }
}
