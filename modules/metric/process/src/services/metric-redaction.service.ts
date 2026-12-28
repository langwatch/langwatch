import type { MetricPiiRedactionLevel } from "@langwatch/metric-contract";

import { isRecord, type UnknownRecord } from "../rules/metric-serialization.rules.ts";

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

type StringRef = {
  owner: UnknownRecord;
  key: string;
  syntheticKey: string;
  /** The OTLP attribute this string belongs to, when it sits under one. */
  attributeName?: string;
};

/** The attribute an OTLP KeyValue node names, when this node is one. */
function extractOtlpAttributeName(value: UnknownRecord): string | undefined {
  return typeof value.key === "string" && "value" in value ? value.key : undefined;
}

/**
 * `syntheticKey` addresses the leaf and is built from array indices, so it can never satisfy a
 * sensitive-NAME rule: a point attribute list yields `point.0.value.stringValue`. The owning
 * attribute's real name travels with it so those rules can run on this pipeline at all.
 */
function collectStringRefs({
  value,
  prefix,
  out,
  attributeName,
}: {
  value: unknown;
  prefix: string;
  out: StringRef[];
  attributeName?: string;
}): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      collectStringRefs({
        value: item,
        prefix: `${prefix}.${index}`,
        out,
        attributeName,
      }),
    );
    return;
  }
  if (!isRecord(value)) return;
  const ownName = extractOtlpAttributeName(value) ?? attributeName;
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (key === "stringValue" && typeof child === "string") {
      out.push({ owner: value, key, syntheticKey: path, attributeName });
    } else {
      collectStringRefs({
        value: child,
        prefix: path,
        out,
        attributeName: ownName,
      });
    }
  }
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
    const refs: StringRef[] = [];
    collectStringRefs({
      value: args.resourceAttributes,
      prefix: "resource",
      out: refs,
    });
    collectStringRefs({
      value: args.scopeAttributes,
      prefix: "scope",
      out: refs,
    });
    collectStringRefs({
      value: args.pointAttributes,
      prefix: "point",
      out: refs,
    });
    collectStringRefs({
      value: args.exemplarAttributes,
      prefix: "exemplar",
      out: refs,
    });
    const attributes: Record<string, string> = Object.fromEntries(
      refs.map((ref): [string, string] => {
        const value = ref.owner[ref.key];
        return [ref.syntheticKey, typeof value === "string" ? value : String(value)];
      }),
    );
    const attributeNames = Object.fromEntries(
      refs.flatMap((ref) =>
        ref.attributeName === undefined ? [] : [[ref.syntheticKey, ref.attributeName]],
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
      const redacted = attributes[ref.syntheticKey];
      if (redacted !== undefined) ref.owner[ref.key] = redacted;
    }
  }
}
