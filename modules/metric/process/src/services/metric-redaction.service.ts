import type { MetricPiiRedactionLevel } from "@langwatch/metric-contract";
import { collectOtlpStringRefs, type OtlpStringRef } from "@langwatch/otlp";

import type { UnknownRecord } from "../rules/metric-serialization.rules.ts";

/** Private redaction dependency for metric preparation. */
export interface MetricRedaction {
  /** Removes what the project's policy never stores, in place; throws when it cannot be read. */
  dropMetricContent(input: {
    resourceMetrics: readonly unknown[];
    projectId: string;
  }): Promise<void>;
  redactMetricAttributes(
    input: {
      attributes: Record<string, string>;
      resourceAttributes: Record<string, string>;
      attributeNames?: Record<string, string>;
      /** The point's own key, which the PII redaction model's priced request is derived from. */
      recordKey?: string;
    },
    level: MetricPiiRedactionLevel,
    tenantId?: string,
  ): Promise<void>;
}

/** Applies the redaction port to every nested AnyValue string in one OTLP point. */
export class MetricRedactionService {
  private constructor(private readonly redaction: MetricRedaction) {}

  static create(options: { redaction: MetricRedaction }): MetricRedactionService {
    return new MetricRedactionService(options.redaction);
  }

  /**
   * Removes dropped content from a whole request, before any text is redacted. All its resources
   * go together, as series that a dropped resource attribute told apart have to be compared.
   */
  async dropContent({
    resourceMetrics,
    projectId,
  }: {
    resourceMetrics: readonly UnknownRecord[];
    projectId: string;
  }): Promise<void> {
    if (resourceMetrics.length === 0) return;
    await this.redaction.dropMetricContent({ resourceMetrics, projectId });
  }

  /** Redacts every nested AnyValue string without flattening its stored type. */
  async redactTypedAttributes(args: {
    resourceAttributes: unknown;
    scopeAttributes: unknown;
    pointAttributes: unknown;
    exemplarAttributes: unknown;
    piiRedactionLevel: MetricPiiRedactionLevel;
    tenantId: string;
    recordKey?: string | undefined;
  }): Promise<void> {
    const refs: OtlpStringRef[] = [];
    collectOtlpStringRefs({
      value: args.resourceAttributes,
      prefix: "resource",
      refs,
    });
    collectOtlpStringRefs({
      value: args.scopeAttributes,
      prefix: "scope",
      refs,
    });
    collectOtlpStringRefs({
      value: args.pointAttributes,
      prefix: "point",
      refs,
    });
    collectOtlpStringRefs({
      value: args.exemplarAttributes,
      prefix: "exemplar",
      refs,
    });
    const attributes: Record<string, string> = Object.fromEntries(
      refs.map((ref): [string, string] => {
        const value = ref.owner[ref.key];
        return [ref.path, typeof value === "string" ? value : String(value)];
      }),
    );
    const attributeNames = Object.fromEntries(
      refs.flatMap((ref) =>
        ref.attributeName === undefined ? [] : [[ref.path, ref.attributeName]],
      ),
    );
    await this.redaction.redactMetricAttributes(
      {
        attributes,
        resourceAttributes: {},
        attributeNames,
        ...(args.recordKey === undefined ? {} : { recordKey: args.recordKey }),
      },
      args.piiRedactionLevel,
      args.tenantId,
    );
    for (const ref of refs) {
      const redacted = attributes[ref.path];
      if (redacted !== undefined) ref.owner[ref.key] = redacted;
    }
  }
}
