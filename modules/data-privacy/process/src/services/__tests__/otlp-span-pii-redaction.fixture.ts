import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { TenantId } from "@langwatch/eventing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OtlpKeyValue, OtlpSpan } from "@langwatch/otlp/trace-request";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import {
  type PiiModelRedactionFailure,
  piiModelRedactionFailure,
} from "../../rules/pii-redaction-model.rules.ts";
import type { DataPrivacyResolutionService } from "../data-privacy-resolution.service.ts";
import { OtlpSpanPiiRedactionService } from "../otlp-span-pii-redaction.service.ts";
import {
  DEFAULT_PII_REDACTION_MAX_ATTRIBUTE_LENGTH,
  type OtlpSpanPiiRedactionServiceDependencies,
} from "../pii-redaction-policy.service.ts";
import type { PiiRedactionModelService } from "../pii-redaction-model.service.ts";

type ModelClearInput = Parameters<PiiRedactionModelService["clear"]>[0];

/** One batch as the PII model double received it. */
export type ModelCall = {
  texts: readonly string[];
  entities?: readonly string[] | undefined;
  projectId?: string | undefined;
  spareNamesAndPlaces?: readonly boolean[] | undefined;
  recordKey?: string | undefined;
};

/** The PII model as the span pass sees it: records each batch and answers from `answer`. */
export class FakePiiModel implements Pick<PiiRedactionModelService, "clear" | "isConfigured"> {
  readonly calls: ModelCall[] = [];
  configuredAsks = 0;

  constructor(
    private readonly behaviour: {
      answer?: (texts: readonly string[], call: ModelCall) => (string | null)[];
      failsWith?: PiiModelRedactionFailure;
      configured?: boolean;
    } = {},
  ) {}

  async isConfigured(): Promise<boolean> {
    this.configuredAsks += 1;
    return this.behaviour.configured ?? true;
  }

  async clear(input: ModelClearInput): Promise<(string | null)[]> {
    const call: ModelCall = {
      texts: input.texts,
      entities: input.entities,
      projectId: input.projectId,
      spareNamesAndPlaces: input.spareNamesAndPlaces,
      recordKey: input.recordKey,
    };
    this.calls.push(call);
    if (this.behaviour.failsWith) {
      throw piiModelRedactionFailure({ reason: this.behaviour.failsWith });
    }
    return this.behaviour.answer?.(input.texts, call) ?? input.texts.map(() => "[PERSON]");
  }

  /** Every text the model was sent, across all its batches. */
  sentTexts(): string[] {
    return this.calls.flatMap((call) => [...call.texts]);
  }
}

/** A policy over the platform default, secrets on, at the essential level unless overridden. */
export function resolvedPolicy(over: Partial<ResolvedDataPrivacy> = {}): ResolvedDataPrivacy {
  return {
    categories: { ...PLATFORM_DEFAULT_DATA_PRIVACY.categories },
    pii: { level: "essential", entities: [], exceptPatterns: [] },
    secrets: { enabled: true, customPatterns: [] },
    customAttributes: [],
    ...over,
  };
}

/** The strict policy, optionally with do-not-redact exceptions. */
export function strictPolicy(exceptPatterns: string[] = []): ResolvedDataPrivacy {
  return resolvedPolicy({ pii: { level: "strict", entities: [], exceptPatterns } });
}

/** A policy source answering one policy, or failing with an error. */
export function dataPrivacyReturning(
  policy: ResolvedDataPrivacy | Error,
): Pick<DataPrivacyResolutionService, "getResolvedForProject"> {
  return new (class implements Pick<DataPrivacyResolutionService, "getResolvedForProject"> {
    async getResolvedForProject(): Promise<ResolvedDataPrivacy> {
      if (policy instanceof Error) throw policy;
      return policy;
    }
  })();
}

/** Feature flags answering every key alike. */
export const flagsSaying = (enabled: boolean): FeatureFlagApi =>
  createApiFixture<FeatureFlagApi>({ isEnabled: async () => enabled });

export function spanWith(attributes: OtlpKeyValue[]): OtlpSpan {
  return {
    traceId: "trace-1",
    spanId: "span-1",
    name: "llm call",
    kind: 3,
    startTimeUnixNano: "1",
    endTimeUnixNano: "2",
    attributes,
    events: [],
    links: [],
    status: { message: null, code: null },
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

/** A span service over the model double; defaults: enforced, outside production, flags off. */
export function spanServiceWith({
  model,
  policy = resolvedPolicy(),
  isProduction = false,
  nativePolicyEnforced = true,
  featureFlags = flagsSaying(false),
  maxAttributeLength = DEFAULT_PII_REDACTION_MAX_ATTRIBUTE_LENGTH,
}: {
  model: OtlpSpanPiiRedactionServiceDependencies["model"];
  policy?: ResolvedDataPrivacy | Error;
  isProduction?: boolean;
  nativePolicyEnforced?: boolean;
  /** `null` builds the service with no feature-flag service at all. */
  featureFlags?: FeatureFlagApi | null;
  maxAttributeLength?: number;
}): OtlpSpanPiiRedactionService {
  return OtlpSpanPiiRedactionService.create({
    model,
    isProduction,
    nativePolicyEnforced,
    piiRedactionMaxAttributeLength: maxAttributeLength,
    dataPrivacy: dataPrivacyReturning(policy),
    ...(featureFlags ? { featureFlags } : {}),
  });
}

export const TENANT = "project-1" as TenantId;

export const attributeValue = (span: OtlpSpan, key: string): string | undefined =>
  span.attributes.find((attribute) => attribute.key === key)?.value.stringValue ?? void 0;
