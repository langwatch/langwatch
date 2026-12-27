import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  PRIVACY_PII_INCOMPLETE_MARKER_ATTR,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { TenantId } from "@langwatch/eventing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { type OtlpResource, type OtlpSpan } from "@langwatch/otlp/trace-request";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ModelClearInput } from "../../rules/pii-redaction-model.rules.ts";
import type { DataPrivacyResolutionService } from "../data-privacy-resolution.service.ts";
import { OtlpSpanPiiRedactionService } from "../otlp-span-pii-redaction.service.ts";
import { PiiLocalCheckService } from "../pii-local-check.service.ts";
import type { PiiRedactionModelService } from "../pii-redaction-model.service.ts";

/**
 * Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */

/** The model as the policy service sees it: it answers a batch, leaves it, or breaks. */
class FakePiiModel implements Pick<PiiRedactionModelService, "findClearing"> {
  readonly calls: { texts: readonly string[]; level: string; entities?: readonly string[] }[] = [];

  constructor(
    private readonly answer: (texts: readonly string[]) => (string | null)[] | null = (texts) =>
      texts.map(() => "[PERSON]"),
  ) {}

  async findClearing({ texts, piiRedactionLevel, entities }: ModelClearInput) {
    this.calls.push({ texts, level: piiRedactionLevel, entities });
    return this.answer(texts);
  }
}

/** The model takes no batch, so each is checked in this process. */
const notConfigured = () => new FakePiiModel(() => null);

const breakLocalCheck = () =>
  vi.spyOn(PiiLocalCheckService.prototype, "clear").mockRejectedValue(new Error("check broke"));

function resolvedPolicy(over: Partial<ResolvedDataPrivacy> = {}): ResolvedDataPrivacy {
  return {
    categories: { ...PLATFORM_DEFAULT_DATA_PRIVACY.categories },
    pii: { level: "essential", entities: [], exceptPatterns: [] },
    secrets: { enabled: true, customPatterns: [] },
    customAttributes: [],
    ...over,
  };
}

function dataPrivacyReturning(
  policy: ResolvedDataPrivacy | Error,
): Pick<DataPrivacyResolutionService, "getResolvedForProject"> {
  return new (class implements Pick<DataPrivacyResolutionService, "getResolvedForProject"> {
    async getResolvedForProject(): Promise<ResolvedDataPrivacy> {
      if (policy instanceof Error) throw policy;
      return policy;
    }
  })();
}

const flagsSaying = (disabled: boolean): FeatureFlagApi =>
  createApiFixture<FeatureFlagApi>({ isEnabled: async () => disabled });

function spanWith(attributes: { key: string; value: { stringValue: string } }[]): OtlpSpan {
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

function serviceWith(options: {
  model: FakePiiModel;
  policy?: ResolvedDataPrivacy | Error;
  isProduction?: boolean;
  nativePolicyEnforced?: boolean;
  maxAttributeLength?: number;
  isSwitchedOff?: boolean;
}): OtlpSpanPiiRedactionService {
  return OtlpSpanPiiRedactionService.create({
    model: options.model,
    isProduction: options.isProduction ?? false,
    nativePolicyEnforced: options.nativePolicyEnforced ?? true,
    piiRedactionMaxAttributeLength: options.maxAttributeLength ?? 250_000,
    dataPrivacy: dataPrivacyReturning(options.policy ?? resolvedPolicy()),
    featureFlags: flagsSaying(options.isSwitchedOff ?? false),
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

const TENANT = "project-1" as TenantId;
const attributeValue = (span: OtlpSpan, key: string): string | undefined =>
  span.attributes.find((attribute) => attribute.key === key)?.value.stringValue ?? void 0;

describe("given a tenant whose policy resolves to the essential level", () => {
  /** @scenario "The essential level scrubs in process and calls nothing" */
  it("scrubs personal data in process and never calls the analysis service", async () => {
    const model = new FakePiiModel();
    const span = spanWith([
      { key: "langwatch.input", value: { stringValue: "mail ana@example.com" } },
    ]);

    await serviceWith({ model }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(attributeValue(span, "langwatch.input")).toBe("mail [EMAIL_ADDRESS]");
    expect(model.calls).toEqual([]);
  });

  /** @scenario "The floor covers every part of a span that carries text" */
  it("scrubs the resource attributes, the event and link attributes and the status message", async () => {
    const model = new FakePiiModel();
    const span = spanWith([]);
    span.events = [
      {
        name: "e",
        timeUnixNano: "1",
        attributes: [{ key: "note", value: { stringValue: "ana@example.com" } }],
        droppedAttributesCount: 0,
      },
    ];
    span.links = [
      {
        traceId: "t",
        spanId: "s",
        attributes: [{ key: "note", value: { stringValue: "bob@example.com" } }],
        droppedAttributesCount: 0,
      },
    ];
    span.status = { message: "failed for cara@example.com", code: 2 } as OtlpSpan["status"];
    const resource: OtlpResource = {
      attributes: [{ key: "host.user", value: { stringValue: "dan@example.com" } }],
      droppedAttributesCount: 0,
    };

    await serviceWith({ model }).redactSpan({
      span,
      resource,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(span.events[0]!.attributes[0]!.value.stringValue).toBe("[EMAIL_ADDRESS]");
    expect(span.links[0]!.attributes[0]!.value.stringValue).toBe("[EMAIL_ADDRESS]");
    expect(span.status?.message).toBe("failed for [EMAIL_ADDRESS]");
    expect(resource.attributes![0]!.value.stringValue).toBe("[EMAIL_ADDRESS]");
  });
});

describe("given a tenant whose policy resolves to the strict level", () => {
  /** @scenario "The strict level runs the floor first and escalates for the rest" */
  it("runs the native floor first and then asks the analysis service for the rest", async () => {
    const model = new FakePiiModel((texts) => texts.map((t) => `${t}|analyzed`));
    const span = spanWith([
      { key: "langwatch.input", value: { stringValue: "Ana Silva at ana@example.com" } },
    ]);

    await serviceWith({
      model,
      policy: resolvedPolicy({ pii: { level: "strict", entities: [], exceptPatterns: [] } }),
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]!.texts).toEqual(["Ana Silva at [EMAIL_ADDRESS]"]);
    expect(model.calls[0]!.level).toBe("STRICT");
    expect(model.calls[0]!.entities).toBeUndefined();
    expect(attributeValue(span, "langwatch.input")).toBe("Ana Silva at [EMAIL_ADDRESS]|analyzed");
  });

  /** @scenario "A policy with exceptions narrows what leaves the process" */
  it("narrows the analysis call to the strict-only identifiers when the policy has exceptions", async () => {
    const model = new FakePiiModel();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana Silva" } }]);

    await serviceWith({
      model,
      policy: resolvedPolicy({
        pii: { level: "strict", entities: [], exceptPatterns: ["ops@example\\.com"] },
      }),
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(model.calls[0]!.entities).toEqual([
      "LOCATION",
      "PERSON",
      "AU_ACN",
      "AU_MEDICARE",
      "IN_VEHICLE_REGISTRATION",
      "IN_VOTER",
      "IN_PASSPORT",
    ]);
  });
});

describe("given a tenant whose policy resolves to a custom selection", () => {
  /** @scenario "A custom level sends only the identifiers it selected and the native engine cannot detect" */
  it("sends only the selected identifiers the native engine cannot detect", async () => {
    const model = new FakePiiModel();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana in Berlin" } }]);

    await serviceWith({
      model,
      policy: resolvedPolicy({
        pii: { level: "custom", entities: ["EMAIL_ADDRESS", "PERSON"], exceptPatterns: [] },
      }),
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(model.calls[0]!.entities).toEqual(["PERSON"]);
  });

  /** @scenario "A custom level sends only the identifiers it selected and the native engine cannot detect" */
  it("skips the analysis service entirely when every selection is native", async () => {
    const model = new FakePiiModel();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "ana@example.com" } }]);

    await serviceWith({
      model,
      policy: resolvedPolicy({
        pii: { level: "custom", entities: ["EMAIL_ADDRESS"], exceptPatterns: [] },
      }),
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(model.calls).toEqual([]);
    expect(attributeValue(span, "langwatch.input")).toBe("[EMAIL_ADDRESS]");
  });
});

describe("given the per-request level and the resolved policy disagree", () => {
  /** @scenario "The ingestion call may escalate while the policy sits at the default" */
  it("lets the request escalate to strict while the policy is at the platform default", async () => {
    const model = new FakePiiModel();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana Silva" } }]);

    await serviceWith({ model }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "STRICT",
      tenantId: TENANT,
    });

    expect(model.calls).toHaveLength(1);
  });

  /** @scenario "An explicit policy level beats the level the ingestion call asked for" */
  it("lets an explicit policy level win over the request", async () => {
    const model = new FakePiiModel();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "ana@example.com" } }]);

    await serviceWith({
      model,
      policy: resolvedPolicy({ pii: { level: "disabled", entities: [], exceptPatterns: [] } }),
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "STRICT",
      tenantId: TENANT,
    });

    expect(model.calls).toEqual([]);
    expect(attributeValue(span, "langwatch.input")).toBe("ana@example.com");
  });
});

describe("given the strict analysis service cannot run", () => {
  /** @scenario "A strict span the model does not take is checked in the process" */
  it("masks the name itself and marks nothing when no service takes the span", async () => {
    const model = notConfigured();
    const span = spanWith([
      { key: "langwatch.input", value: { stringValue: "Ana Silva at ana@example.com" } },
    ]);

    await serviceWith({
      model,
      policy: resolvedPolicy({ pii: { level: "strict", entities: [], exceptPatterns: [] } }),
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(attributeValue(span, PRIVACY_PII_INCOMPLETE_MARKER_ATTR)).toBeUndefined();
    expect(attributeValue(span, "langwatch.input")).toBe("[PERSON] at [EMAIL_ADDRESS]");
  });

  /** @scenario "A strict check that breaks marks the span rather than hiding the gap" */
  it("stamps the marker once however many times a span passes through", async () => {
    breakLocalCheck();
    const model = notConfigured();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana Silva" } }]);
    const service = serviceWith({
      model,
      policy: resolvedPolicy({ pii: { level: "strict", entities: [], exceptPatterns: [] } }),
    });

    await service.redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });
    await service.redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(
      span.attributes.filter((a) => a.key === PRIVACY_PII_INCOMPLETE_MARKER_ATTR),
    ).toHaveLength(1);
  });

  /** @scenario "Production refuses a span it could not fully scrub" */
  it("re-throws in production rather than storing names and locations", async () => {
    breakLocalCheck();
    const model = notConfigured();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana Silva" } }]);

    await expect(
      serviceWith({
        model,
        isProduction: true,
        policy: resolvedPolicy({ pii: { level: "strict", entities: [], exceptPatterns: [] } }),
      }).redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "ESSENTIAL",
        tenantId: TENANT,
      }),
    ).rejects.toThrow("check broke");
  });

  /** @scenario "A strict check that breaks marks the span rather than hiding the gap" */
  it("keeps the native floor and marks the span outside production", async () => {
    breakLocalCheck();
    const model = notConfigured();
    const span = spanWith([
      { key: "langwatch.input", value: { stringValue: "Ana Silva at ana@example.com" } },
    ]);

    await serviceWith({
      model,
      policy: resolvedPolicy({ pii: { level: "strict", entities: [], exceptPatterns: [] } }),
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(attributeValue(span, "langwatch.input")).toBe("Ana Silva at [EMAIL_ADDRESS]");
    expect(attributeValue(span, PRIVACY_PII_INCOMPLETE_MARKER_ATTR)).toBe("strict");
  });
});

describe("given no policy can be resolved for the span", () => {
  /** @scenario "Nothing resolvable falls back to the analysis-service path unchanged" */
  it("falls back to the analysis-service path when no tenant is known", async () => {
    const model = new FakePiiModel();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "ana@example.com" } }]);

    await serviceWith({ model }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
    });

    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]!.level).toBe("ESSENTIAL");
  });

  /** @scenario "Nothing resolvable falls back to the analysis-service path unchanged" */
  it("falls back to the analysis-service path when resolution fails", async () => {
    const model = new FakePiiModel();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "ana@example.com" } }]);

    await serviceWith({ model, policy: new Error("database down") }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(model.calls).toHaveLength(1);
  });

  /** @scenario "The kill switch sends every span down the analysis-service path" */
  it("falls back to the analysis-service path when the native kill switch is set", async () => {
    const model = new FakePiiModel();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "ana@example.com" } }]);

    await serviceWith({ model, nativePolicyEnforced: false }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(model.calls).toHaveLength(1);
  });

  /** @scenario "A pass without the native floor masks its identifiers in the local check too" */
  it("masks the essential identifiers when no model takes the span", async () => {
    const model = notConfigured();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "ana@example.com" } }]);

    await serviceWith({ model, nativePolicyEnforced: false, isProduction: true }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(attributeValue(span, "langwatch.input")).toBe("[EMAIL_ADDRESS]");
    expect(attributeValue(span, PRIVACY_PII_INCOMPLETE_MARKER_ATTR)).toBeUndefined();
  });

  /** @scenario "An explicit policy level beats the level the ingestion call asked for" */
  it("redacts nothing at the DISABLED level", async () => {
    const model = new FakePiiModel();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "ana@example.com" } }]);

    await serviceWith({ model, nativePolicyEnforced: false }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "DISABLED",
      tenantId: TENANT,
    });

    expect(model.calls).toEqual([]);
    expect(attributeValue(span, "langwatch.input")).toBe("ana@example.com");
  });
});

describe("given strict analysis is switched off", () => {
  const strict = resolvedPolicy({ pii: { level: "strict", entities: [], exceptPatterns: [] } });

  /** @scenario "Strict analysis switched off marks the span" */
  it("stores the name with the marker", async () => {
    const model = new FakePiiModel();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana Silva" } }]);

    await serviceWith({
      model,
      isSwitchedOff: true,
      policy: strict,
    }).redactSpan({ span, resource: null, piiRedactionLevel: "ESSENTIAL", tenantId: TENANT });

    expect(model.calls).toEqual([]);
    expect(attributeValue(span, "langwatch.input")).toBe("Ana Silva");
    expect(attributeValue(span, PRIVACY_PII_INCOMPLETE_MARKER_ATTR)).toBe("strict");
  });

  /** @scenario "Strict analysis switched off marks the span" */
  it("replaces a marker the sender put there that is not text", async () => {
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana Silva" } }]);
    span.attributes.push({ key: PRIVACY_PII_INCOMPLETE_MARKER_ATTR, value: { boolValue: false } });

    await serviceWith({
      model: new FakePiiModel(),
      isSwitchedOff: true,
      policy: strict,
    }).redactSpan({ span, resource: null, piiRedactionLevel: "ESSENTIAL", tenantId: TENANT });

    const markers = span.attributes.filter(({ key }) => key === PRIVACY_PII_INCOMPLETE_MARKER_ATTR);
    expect(markers.map(({ value }) => value)).toEqual([{ stringValue: "strict" }]);
  });
});

describe("given a rule that cannot be read and no analysis service", () => {
  /** @scenario "A span whose rule could not be read is marked where the check in the process reads it" */
  it("marks the span, as the rule may have asked for names", async () => {
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "I am Ana Silva" } }]);

    await serviceWith({
      model: notConfigured(),
      policy: new Error("database unreachable"),
      isProduction: true,
    }).redactSpan({ span, resource: null, piiRedactionLevel: "ESSENTIAL", tenantId: TENANT });

    expect(attributeValue(span, PRIVACY_PII_INCOMPLETE_MARKER_ATTR)).toBe("strict");
  });
});

describe("given a span whose text exceeds the batch budget", () => {
  /** @scenario "A span past 1,000,000 characters keeps its first 1,000,000 redacted and the rest truncated" */
  it("sends the value up to the limit and stores the marker for the rest", async () => {
    const model = new FakePiiModel();
    const span = spanWith([
      { key: "small", value: { stringValue: "Ana Silva" } },
      { key: "huge", value: { stringValue: "x".repeat(200) } },
    ]);

    await serviceWith({
      model,
      nativePolicyEnforced: false,
      maxAttributeLength: 50,
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "STRICT",
      tenantId: TENANT,
    });

    expect(model.calls[0]!.texts).toEqual(["Ana Silva", "x".repeat(41)]);
    expect(attributeValue(span, "huge")).toBe("[PERSON][TRUNCATED]");
  });

  /** @scenario "The span budget never splits a surrogate pair" */
  it("stores the marker for a one-character value after a value cut before a pair", async () => {
    const model = new FakePiiModel();
    const span = spanWith([
      { key: "cut", value: { stringValue: "ab😀cd" } },
      { key: "next", value: { stringValue: "z" } },
    ]);

    await serviceWith({ model, nativePolicyEnforced: false, maxAttributeLength: 3 }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "STRICT",
      tenantId: TENANT,
    });

    expect(model.calls[0]!.texts).toEqual(["ab"]);
    expect(attributeValue(span, "next")).toBe("[TRUNCATED]");
  });

  /** @scenario "A process that injected no usable limit uses 1,000,000 characters" */
  it("falls back to the platform ceiling when the configured one is not a usable number", async () => {
    const model = new FakePiiModel();
    const span = spanWith([{ key: "a", value: { stringValue: "Ana Silva" } }]);

    await serviceWith({
      model,
      nativePolicyEnforced: false,
      maxAttributeLength: Number.NaN,
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "STRICT",
      tenantId: TENANT,
    });

    expect(model.calls[0]!.texts).toEqual(["Ana Silva"]);
  });
});

describe("given the analysis service answers with the wrong number of results", () => {
  /** @scenario "A batch answered with the wrong number of results is checked in the process" */
  it("checks the span in the process rather than writing one value over another", async () => {
    const model = new FakePiiModel(() => []);
    const span = spanWith([{ key: "a", value: { stringValue: "I am Ana Silva" } }]);

    await serviceWith({ model, nativePolicyEnforced: false }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "STRICT",
      tenantId: TENANT,
    });

    expect(attributeValue(span, "a")).toBe("I am [PERSON]");
  });

  /** @scenario "A batch answered with the wrong number of results is checked in the process" */ it("leaves a value the service reports unchanged", async () => {
    const model = new FakePiiModel(() => [null]);
    const span = spanWith([{ key: "a", value: { stringValue: "nothing here" } }]);

    await serviceWith({ model, nativePolicyEnforced: false }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "STRICT",
      tenantId: TENANT,
    });

    expect(attributeValue(span, "a")).toBe("nothing here");
  });
});

describe("given a service built without a feature-flag service", () => {
  /** @scenario "Nothing resolvable falls back to the analysis-service path unchanged" */
  it("still runs the analysis pass", async () => {
    const model = new FakePiiModel();
    const span = spanWith([{ key: "a", value: { stringValue: "Ana Silva" } }]);
    const service = OtlpSpanPiiRedactionService.create({
      model,
      isProduction: false,
      nativePolicyEnforced: false,
      piiRedactionMaxAttributeLength: 250_000,
      dataPrivacy: dataPrivacyReturning(resolvedPolicy()),
    });

    await service.redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "STRICT",
      tenantId: TENANT,
    });

    expect(model.calls).toHaveLength(1);
  });
});
