/**
 * PII redaction over the flattened OTLP record shapes: log records and metric attributes.
 * The span half lives in `otlp-span-pii-redaction.service.ts`, which composes this one.
 */

import type {
  PiiLevel,
  PiiReadAround,
  ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { TenantId } from "@langwatch/eventing";
import {
  redactAttributeInTurns,
  redactStringInTurns,
  reservesModelOrToolName,
} from "@langwatch/redaction/pii";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";

import { isHeldOut } from "../rules/pii-held-out.rules.ts";
import {
  type PiiModelScope,
  piiModelScopeOf,
  scopedTextOf,
  UNSCOPED_PII_MODEL,
} from "../rules/pii-model-scope.rules.ts";
import { maskNationalIdsInText } from "../rules/pii-national-id-findings.rules.ts";
import {
  budgetedTextOf,
  analysisItemOf,
  budgetUsedAfter,
  storedTextOf,
} from "../rules/pii-redaction-budget.rules.ts";
import { PiiCheckStoppedError } from "./pii-redaction-model.service.ts";
import type {
  OtlpSpanPiiRedactionServiceDependencies,
  PiiAnalysisItem,
  PIICheckOptions,
  PiiRedactionPolicyService,
} from "./pii-redaction-policy.service.ts";

/**
 * Accumulator used by the record-shaped redaction paths (logs, metrics). Tracks parallel arrays
 * of texts and their write-backs plus a cumulative length budget enforced by `tryPush`.
 */
type RedactionBatch = {
  items: PiiAnalysisItem[];
  /** One per sent item: stores the item's clearing, or its value with the marker if cut. */
  writes: ((cleared: string | null) => void)[];
  tryPush: (entry: {
    /** The attribute name the field rule reads; null for free text such as a log body. */
    name: string | null;
    value: string;
    isNameExempt: boolean;
    write: (redacted: string) => void;
  }) => void;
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
  private async redactRecordNative({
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
  }): Promise<void> {
    for (const key of Object.keys(record)) {
      const value = record[key];
      if (value && value.length > 0) {
        const { text } = await redactAttributeInTurns({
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
  private async applyNativeLogPass(
    log: {
      body: string;
      attributes: Record<string, string>;
      resourceAttributes: Record<string, string>;
      attributeNames?: Record<string, string>;
    },
    policy: ResolvedDataPrivacy,
  ): Promise<void> {
    if (!this.policy.nativePassActive(policy)) {
      return;
    }

    const compiled = this.policy.compileNativePatterns(policy);
    if (log.body) {
      const { text } = await redactStringInTurns({
        text: log.body,
        policy,
        compiledSecretPatterns: compiled.secrets,
        compiledPiiExceptions: compiled.piiExceptions,
      });
      if (text !== log.body) {
        log.body = text;
      }
    }

    await this.redactRecordNative({
      record: log.attributes,
      policy,
      compiled,
      attributeNames: log.attributeNames,
    });
    await this.redactRecordNative({
      record: log.resourceAttributes,
      policy,
      compiled,
    });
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
    const native = await this.policy.resolveNativeContext(tenantId, piiRedactionLevel);
    if (native.kind === "analysis") {
      if (native.nationalIdFloor) {
        log.body = maskNationalIdsInText(log.body);
        maskRecordNationalIds(log.attributes);
        maskRecordNationalIds(log.resourceAttributes);
      }
      await this.lambdaRedactLog(log, piiRedactionLevel, {
        projectId: tenantId,
        levelUnresolved: native.levelUnresolved,
      });

      return;
    }

    await this.applyNativeLogPass(log, native.policy);
    const lambda = this.policy.deriveLambdaAfterNative(native.policy);
    if (lambda) {
      await this.lambdaRedactLog(log, "STRICT", {
        entities: lambda.entities,
        exceptPatterns: lambda.exceptPatterns,
        projectId: tenantId,
        effectivePiiLevel: native.level,
        readAround: lambda.readAround,
        scope: piiModelScopeOf(native.policy.pii),
      });
    }
  }

  private async lambdaRedactLog(
    log: {
      body: string;
      attributes: Record<string, string>;
      resourceAttributes: Record<string, string>;
      attributeNames?: Record<string, string>;
      recordKey?: string;
    },
    piiRedactionLevel: PIIRedactionLevel,
    lambda?: {
      entities?: readonly string[];
      exceptPatterns?: readonly string[];
      projectId?: string | undefined;
      effectivePiiLevel?: PiiLevel | undefined;
      readAround?: PiiReadAround | undefined;
      levelUnresolved?: true | undefined;
      scope?: PiiModelScope;
    },
  ): Promise<void> {
    const redaction = await this.policy.resolveRedactionOptions({
      piiRedactionLevel,
      entities: lambda?.entities,
      exceptPatterns: lambda?.exceptPatterns,
      projectId: lambda?.projectId,
      effectivePiiLevel: lambda?.effectivePiiLevel,
      readAround: lambda?.readAround,
      levelUnresolved: lambda?.levelUnresolved,
    });
    if (redaction.kind === "skip_redaction") {
      return;
    }
    const { options } = redaction;

    const batch = this.createRedactionBatch(lambda?.scope ?? UNSCOPED_PII_MODEL);
    // The body is free text, not an attribute value, so no hold-out applies:
    // an identifier written in a sentence sits next to content that may well
    // hold personal data.
    if (log.body) {
      batch.tryPush({
        name: null,
        value: log.body,
        isNameExempt: false,
        write: (redacted) => {
          log.body = redacted;
        },
      });
    }

    const isPolicyUnread = lambda?.levelUnresolved === true;
    this.collectRecordEntries({
      batch,
      record: log.attributes,
      attributeNames: log.attributeNames,
      isPolicyUnread,
    });
    this.collectRecordEntries({ batch, record: log.resourceAttributes, isPolicyUnread });

    await this.applyRedactionBatch(batch, options, log.recordKey);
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
    const native = await this.policy.resolveNativeContext(tenantId, piiRedactionLevel);
    if (native.kind === "analysis") {
      if (native.nationalIdFloor) {
        maskRecordNationalIds(metric.attributes);
        maskRecordNationalIds(metric.resourceAttributes);
      }
      await this.lambdaRedactMetricAttributes(metric, piiRedactionLevel, {
        projectId: tenantId,
        levelUnresolved: native.levelUnresolved,
      });

      return;
    }

    await this.applyNativeMetricPass(metric, native.policy);

    const lambda = this.policy.deriveLambdaAfterNative(native.policy);
    if (lambda) {
      await this.lambdaRedactMetricAttributes(metric, "STRICT", {
        entities: lambda.entities,
        exceptPatterns: lambda.exceptPatterns,
        projectId: tenantId,
        effectivePiiLevel: native.level,
        readAround: lambda.readAround,
        scope: piiModelScopeOf(native.policy.pii),
      });
    }
  }

  private async applyNativeMetricPass(
    metric: {
      attributes: Record<string, string>;
      resourceAttributes: Record<string, string>;
      attributeNames?: Record<string, string>;
    },
    policy: ResolvedDataPrivacy,
  ): Promise<void> {
    if (!this.policy.nativePassActive(policy)) return;
    const compiled = this.policy.compileNativePatterns(policy);
    await this.redactRecordNative({
      record: metric.attributes,
      policy,
      compiled,
      attributeNames: metric.attributeNames,
    });
    await this.redactRecordNative({ record: metric.resourceAttributes, policy, compiled });
  }

  private async lambdaRedactMetricAttributes(
    metric: {
      attributes: Record<string, string>;
      resourceAttributes: Record<string, string>;
      attributeNames?: Record<string, string>;
      /** The point's own key; see `DataPrivacyMetricAttributes.recordKey`. */
      recordKey?: string;
    },
    piiRedactionLevel: PIIRedactionLevel,
    lambda?: {
      entities?: readonly string[];
      exceptPatterns?: readonly string[];
      projectId?: string | undefined;
      effectivePiiLevel?: PiiLevel | undefined;
      readAround?: PiiReadAround | undefined;
      levelUnresolved?: true | undefined;
      scope?: PiiModelScope;
    },
  ): Promise<void> {
    const redaction = await this.policy.resolveRedactionOptions({
      piiRedactionLevel,
      entities: lambda?.entities,
      exceptPatterns: lambda?.exceptPatterns,
      projectId: lambda?.projectId,
      effectivePiiLevel: lambda?.effectivePiiLevel,
      readAround: lambda?.readAround,
      levelUnresolved: lambda?.levelUnresolved,
    });
    if (redaction.kind === "skip_redaction") {
      return;
    }
    const { options } = redaction;

    const batch = this.createRedactionBatch(lambda?.scope ?? UNSCOPED_PII_MODEL);
    const isPolicyUnread = lambda?.levelUnresolved === true;
    this.collectRecordEntries({
      batch,
      record: metric.attributes,
      attributeNames: metric.attributeNames,
      isPolicyUnread,
    });
    this.collectRecordEntries({ batch, record: metric.resourceAttributes, isPolicyUnread });

    await this.applyRedactionBatch(batch, options, metric.recordKey);
  }

  /** A record's batch: each value's parts budgeted in order, so it sends at most its limit. */
  private createRedactionBatch(scope: PiiModelScope): RedactionBatch {
    const items: PiiAnalysisItem[] = [];
    const writes: ((cleared: string | null) => void)[] = [];
    const budget = this.deps.piiRedactionMaxAttributeLength;
    const used = { characters: 0 };

    return {
      items,
      writes,
      tryPush({ name, value, isNameExempt, write }) {
        const scoped = scopedTextOf({ key: name, value, scope });
        const exempt = scoped.whole && isNameExempt;
        const parts = scoped.pieces.map((text, index) => {
          const budgeted = budgetedTextOf({ text, used: used.characters, budget });
          used.characters = budgetUsedAfter({ budgeted, used: used.characters, budget });
          const field = scoped.fields[index];
          const item = analysisItemOf({
            budgeted,
            isNameExempt: exempt,
            field,
            attributeName: scoped.attributeName,
          });
          return { budgeted, item, stored: storedTextOf({ budgeted, cleared: null }) };
        });
        const store = () => {
          const stored = scoped.rebuild(parts.map((part) => part.stored));
          if (stored !== value) write(stored);
        };
        let pending = 0;
        for (const part of parts) {
          if (part.budgeted.sent.length === 0) continue;
          pending++;
          items.push(part.item);
          writes.push((cleared) => {
            part.stored = storedTextOf({ budgeted: part.budgeted, cleared });
            pending--;
            if (pending === 0) store();
          });
        }
        if (pending === 0) store();
      },
    };
  }

  /**
   * The log/metric counterpart of the span half's identifier hold-out.
   * `attributeNames` restores the real name for a path-keyed record —
   * `attributes` only, never `resourceAttributes`, which is keyed by its own names already.
   */
  private collectRecordEntries({
    batch,
    record,
    attributeNames,
    isPolicyUnread,
  }: {
    batch: RedactionBatch;
    record: Record<string, string>;
    attributeNames?: Record<string, string> | undefined;
    isPolicyUnread: boolean;
  }): void {
    for (const key of Object.keys(record)) {
      const value = record[key];
      if (!value) continue;
      const name = attributeNames?.[key] ?? key;
      if (isHeldOut({ key: name, value, isPolicyUnread })) continue;
      batch.tryPush({
        name,
        value,
        isNameExempt: reservesModelOrToolName({ key: name, value }),
        write: (redacted) => {
          record[key] = redacted;
        },
      });
    }
  }

  /**
   * `recordKey` names the log record or metric point, so the same text sent again in another
   * record is priced as another model call rather than folded into the first (ADR-201).
   */
  private async applyRedactionBatch(
    batch: RedactionBatch,
    options: PIICheckOptions,
    recordKey: string | undefined,
  ): Promise<void> {
    if (batch.items.length === 0) {
      return;
    }

    this.policy.countAroundPatterns(batch.items, options);
    let results: readonly (string | null)[];
    try {
      const cleared = await this.policy.clearBatch(
        batch.items,
        recordKey === undefined ? options : { ...options, recordKey },
      );
      results = cleared.texts;
    } catch (error) {
      // Stopped on purpose: the record is stored with the native floor.
      if (error instanceof PiiCheckStoppedError) return;
      throw error;
    }

    batch.writes.forEach((write, index) => {
      write(results[index] ?? null);
    });
  }
}

/** Masks check-digit-valid national IDs in every value of a flattened attribute record. */
function maskRecordNationalIds(record: Record<string, string>): void {
  for (const key of Object.keys(record)) {
    const value = record[key];
    if (value) record[key] = maskNationalIdsInText(value);
  }
}
