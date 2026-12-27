import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  PRIVACY_PII_INCOMPLETE_MARKER_ATTR,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { TenantId } from "@langwatch/eventing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { type OtlpResource, type OtlpSpan } from "@langwatch/otlp/trace-request";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { PiiClearing } from "../../rules/pii-analysis.rules.ts";
import type { DataPrivacyResolutionService } from "../data-privacy-resolution.service.ts";
import { OtlpSpanPiiRedactionService } from "../otlp-span-pii-redaction.service.ts";
import type { PiiAnalysisService } from "../pii-analysis.service.ts";

/**
 * Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */

class FakePiiAnalysis implements Pick<
  PiiAnalysisService,
  "clearGoogleDlp" | "clearPresidio" | "close"
> {
  readonly presidioCalls: {
    texts: string[];
    level: string;
    entities?: readonly string[];
  }[] = [];
  readonly dlpCalls: { text: string; exceptPatterns?: readonly string[] }[] = [];
  closed = 0;

  constructor(
    private readonly behaviour: {
      presidio?: (texts: string[]) => (string | null)[];
      presidioThrows?: Error;
      dlpThrows?: Error;
    } = {},
  ) {}

  async clearGoogleDlp(input: {
    text: string;
    piiRedactionLevel: string;
    exceptPatterns?: readonly string[];
  }): Promise<PiiClearing> {
    this.dlpCalls.push({ text: input.text, exceptPatterns: input.exceptPatterns });
    if (this.behaviour.dlpThrows) throw this.behaviour.dlpThrows;
    return { kind: "redacted", text: "[REDACTED]" };
  }

  async clearPresidio({
    texts,
    piiRedactionLevel,
    entities,
  }: {
    texts: string[];
    piiRedactionLevel: string;
    entities?: readonly string[] | undefined;
  }): Promise<(string | null)[]> {
    this.presidioCalls.push({ texts, level: piiRedactionLevel, entities });
    if (this.behaviour.presidioThrows) throw this.behaviour.presidioThrows;
    return this.behaviour.presidio?.(texts) ?? texts.map(() => "[PERSON]");
  }

  async close(): Promise<void> {
    this.closed += 1;
  }
}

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

function spanWith(attributes: OtlpSpan["attributes"]): OtlpSpan {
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
  transport: Pick<PiiAnalysisService, "clearGoogleDlp" | "clearPresidio" | "close">;
  policy?: ResolvedDataPrivacy | Error;
  isLangevalsConfigured?: boolean;
  isProduction?: boolean;
  nativePolicyEnforced?: boolean;
  flagDisabled?: boolean;
  maxAttributeLength?: number;
}): OtlpSpanPiiRedactionService {
  return OtlpSpanPiiRedactionService.create({
    transport: options.transport,
    isLangevalsConfigured: async () => options.isLangevalsConfigured ?? true,
    isProduction: options.isProduction ?? false,
    nativePolicyEnforced: options.nativePolicyEnforced ?? true,
    piiRedactionMaxAttributeLength: options.maxAttributeLength ?? 250_000,
    dataPrivacy: dataPrivacyReturning(options.policy ?? resolvedPolicy()),
    featureFlags: flagsSaying(options.flagDisabled ?? false),
  });
}

const TENANT = "project-1" as TenantId;
const attributeValue = (span: OtlpSpan, key: string): string | undefined =>
  span.attributes.find((attribute) => attribute.key === key)?.value.stringValue ?? void 0;

describe("given a tenant whose policy resolves to the essential level", () => {
  /** @scenario "The essential level scrubs in process and calls nothing" */
  it("scrubs personal data in process and never calls the analysis service", async () => {
    const transport = new FakePiiAnalysis();
    const span = spanWith([
      { key: "langwatch.input", value: { stringValue: "mail ana@example.com" } },
    ]);

    await serviceWith({ transport }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(attributeValue(span, "langwatch.input")).toBe("mail [EMAIL_ADDRESS]");
    expect(transport.presidioCalls).toEqual([]);
  });

  /** @scenario "The floor covers every part of a span that carries text" */
  it("scrubs the resource attributes, the event and link attributes and the status message", async () => {
    const transport = new FakePiiAnalysis();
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

    await serviceWith({ transport }).redactSpan({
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
    const transport = new FakePiiAnalysis({
      presidio: (texts) => texts.map((t) => `${t}|analyzed`),
    });
    const span = spanWith([
      { key: "langwatch.input", value: { stringValue: "Ana Silva at ana@example.com" } },
    ]);

    await serviceWith({
      transport,
      policy: resolvedPolicy({ pii: { level: "strict", entities: [], exceptPatterns: [] } }),
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(transport.presidioCalls).toHaveLength(1);
    expect(transport.presidioCalls[0]!.texts).toEqual(["Ana Silva at [EMAIL_ADDRESS]"]);
    expect(transport.presidioCalls[0]!.level).toBe("STRICT");
    expect(transport.presidioCalls[0]!.entities).toBeUndefined();
    expect(attributeValue(span, "langwatch.input")).toBe("Ana Silva at [EMAIL_ADDRESS]|analyzed");
  });

  /** @scenario "A policy with exceptions narrows what leaves the process" */
  it("narrows the analysis call to the strict-only identifiers when the policy has exceptions", async () => {
    const transport = new FakePiiAnalysis();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana Silva" } }]);

    await serviceWith({
      transport,
      policy: resolvedPolicy({
        pii: { level: "strict", entities: [], exceptPatterns: ["ops@example\\.com"] },
      }),
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(transport.presidioCalls[0]!.entities).toEqual([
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
    const transport = new FakePiiAnalysis();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana in Berlin" } }]);

    await serviceWith({
      transport,
      policy: resolvedPolicy({
        pii: { level: "custom", entities: ["EMAIL_ADDRESS", "PERSON"], exceptPatterns: [] },
      }),
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(transport.presidioCalls[0]!.entities).toEqual(["PERSON"]);
  });

  /** @scenario "A custom level sends only the identifiers it selected and the native engine cannot detect" */
  it("skips the analysis service entirely when every selection is native", async () => {
    const transport = new FakePiiAnalysis();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "ana@example.com" } }]);

    await serviceWith({
      transport,
      policy: resolvedPolicy({
        pii: { level: "custom", entities: ["EMAIL_ADDRESS"], exceptPatterns: [] },
      }),
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(transport.presidioCalls).toEqual([]);
    expect(attributeValue(span, "langwatch.input")).toBe("[EMAIL_ADDRESS]");
  });
});

describe("given the per-request level and the resolved policy disagree", () => {
  /** @scenario "The ingestion call may escalate while the policy sits at the default" */
  it("lets the request escalate to strict while the policy is at the platform default", async () => {
    const transport = new FakePiiAnalysis();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana Silva" } }]);

    await serviceWith({ transport }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "STRICT",
      tenantId: TENANT,
    });

    expect(transport.presidioCalls).toHaveLength(1);
  });

  /** @scenario "An explicit policy level beats the level the ingestion call asked for" */
  it("lets an explicit policy level win over the request", async () => {
    const transport = new FakePiiAnalysis();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "ana@example.com" } }]);

    await serviceWith({
      transport,
      policy: resolvedPolicy({ pii: { level: "disabled", entities: [], exceptPatterns: [] } }),
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "STRICT",
      tenantId: TENANT,
    });

    expect(transport.presidioCalls).toEqual([]);
    expect(attributeValue(span, "langwatch.input")).toBe("ana@example.com");
  });
});

describe("given the strict analysis service cannot run", () => {
  /** @scenario "An unavailable analysis service marks the span rather than hiding the gap" */
  it("marks the span incomplete when the service is not configured outside production", async () => {
    const transport = new FakePiiAnalysis();
    const span = spanWith([
      { key: "langwatch.input", value: { stringValue: "Ana Silva at ana@example.com" } },
    ]);

    await serviceWith({
      transport,
      isLangevalsConfigured: false,
      policy: resolvedPolicy({ pii: { level: "strict", entities: [], exceptPatterns: [] } }),
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(attributeValue(span, PRIVACY_PII_INCOMPLETE_MARKER_ATTR)).toBe("strict");
    expect(attributeValue(span, "langwatch.input")).toBe("Ana Silva at [EMAIL_ADDRESS]");
  });

  /** @scenario "An unavailable analysis service marks the span rather than hiding the gap" */
  it("stamps the marker once however many times a span passes through", async () => {
    const transport = new FakePiiAnalysis();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana Silva" } }]);
    const service = serviceWith({
      transport,
      isLangevalsConfigured: false,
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
    const transport = new FakePiiAnalysis({
      presidioThrows: new Error("presidio down"),
      dlpThrows: new Error("analysis down"),
    });
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana Silva" } }]);

    await expect(
      serviceWith({
        transport,
        isProduction: true,
        policy: resolvedPolicy({ pii: { level: "strict", entities: [], exceptPatterns: [] } }),
      }).redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "ESSENTIAL",
        tenantId: TENANT,
      }),
    ).rejects.toThrow("analysis down");
  });

  /** @scenario "An unavailable analysis service marks the span rather than hiding the gap" */
  it("keeps the native floor and marks the span outside production", async () => {
    const transport = new FakePiiAnalysis({
      presidioThrows: new Error("presidio down"),
      dlpThrows: new Error("analysis down"),
    });
    const span = spanWith([
      { key: "langwatch.input", value: { stringValue: "Ana Silva at ana@example.com" } },
    ]);

    await serviceWith({
      transport,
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
    const transport = new FakePiiAnalysis();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "ana@example.com" } }]);

    await serviceWith({ transport }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
    });

    expect(transport.presidioCalls).toHaveLength(1);
    expect(transport.presidioCalls[0]!.level).toBe("ESSENTIAL");
  });

  /** @scenario "Nothing resolvable falls back to the analysis-service path unchanged" */
  it("falls back to the analysis-service path when resolution fails", async () => {
    const transport = new FakePiiAnalysis();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "ana@example.com" } }]);

    await serviceWith({ transport, policy: new Error("database down") }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(transport.presidioCalls).toHaveLength(1);
  });

  /** @scenario "The kill switch sends every span down the analysis-service path" */
  it("falls back to the analysis-service path when the native kill switch is set", async () => {
    const transport = new FakePiiAnalysis();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "ana@example.com" } }]);

    await serviceWith({ transport, nativePolicyEnforced: false }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(transport.presidioCalls).toHaveLength(1);
  });

  /** @scenario "Production refuses a span it could not fully scrub" */
  it("refuses to store the span when the analysis service is unset in production", async () => {
    const transport = new FakePiiAnalysis();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "ana@example.com" } }]);

    await expect(
      serviceWith({
        transport,
        nativePolicyEnforced: false,
        isLangevalsConfigured: false,
        isProduction: true,
      }).redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "ESSENTIAL",
        tenantId: TENANT,
      }),
    ).rejects.toThrow("LANGEVALS_ENDPOINT is not set");
  });

  /** @scenario "An explicit policy level beats the level the ingestion call asked for" */
  it("redacts nothing at the DISABLED level", async () => {
    const transport = new FakePiiAnalysis();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "ana@example.com" } }]);

    await serviceWith({ transport, nativePolicyEnforced: false }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "DISABLED",
      tenantId: TENANT,
    });

    expect(transport.presidioCalls).toEqual([]);
    expect(attributeValue(span, "langwatch.input")).toBe("ana@example.com");
  });
});

describe("given the operations kill switch for strict analysis is on", () => {
  /** @scenario "An unavailable analysis service marks the span rather than hiding the gap" */
  it("skips the analysis call and marks the span incomplete when the service is unset", async () => {
    const transport = new FakePiiAnalysis();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana Silva" } }]);

    await serviceWith({
      transport,
      flagDisabled: true,
      isLangevalsConfigured: false,
      policy: resolvedPolicy({ pii: { level: "strict", entities: [], exceptPatterns: [] } }),
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(transport.presidioCalls).toEqual([]);
    expect(attributeValue(span, PRIVACY_PII_INCOMPLETE_MARKER_ATTR)).toBe("strict");
  });
});

describe("given a span whose text exceeds the batch budget", () => {
  /** @scenario "A span past 1,000,000 characters keeps its first 1,000,000 redacted and the rest truncated" */
  it("sends the value up to the limit and stores the marker for the rest", async () => {
    const transport = new FakePiiAnalysis();
    const span = spanWith([
      { key: "small", value: { stringValue: "Ana Silva" } },
      { key: "huge", value: { stringValue: "x".repeat(200) } },
    ]);

    await serviceWith({
      transport,
      nativePolicyEnforced: false,
      maxAttributeLength: 50,
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "STRICT",
      tenantId: TENANT,
    });

    expect(transport.presidioCalls[0]!.texts).toEqual(["Ana Silva", "x".repeat(41)]);
    expect(attributeValue(span, "huge")).toBe("[PERSON][TRUNCATED]");
  });

  /** @scenario "The span budget never splits a surrogate pair" */
  it("stores the marker for a one-character value after a value cut before a pair", async () => {
    const transport = new FakePiiAnalysis();
    const span = spanWith([
      { key: "cut", value: { stringValue: "ab😀cd" } },
      { key: "next", value: { stringValue: "z" } },
    ]);

    await serviceWith({ transport, nativePolicyEnforced: false, maxAttributeLength: 3 }).redactSpan(
      { span, resource: null, piiRedactionLevel: "STRICT", tenantId: TENANT },
    );

    expect(transport.presidioCalls[0]!.texts).toEqual(["ab"]);
    expect(attributeValue(span, "next")).toBe("[TRUNCATED]");
  });

  /** @scenario "A process that injected no usable limit uses 1,000,000 characters" */
  it("falls back to the platform ceiling when the configured one is not a usable number", async () => {
    const transport = new FakePiiAnalysis();
    const span = spanWith([{ key: "a", value: { stringValue: "Ana Silva" } }]);

    await serviceWith({
      transport,
      nativePolicyEnforced: false,
      maxAttributeLength: Number.NaN,
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "STRICT",
      tenantId: TENANT,
    });

    expect(transport.presidioCalls[0]!.texts).toEqual(["Ana Silva"]);
  });
});

describe("given the analysis service answers with the wrong number of results", () => {
  /** @scenario "A batch answered with the wrong number of results is refused" */
  it("refuses the span rather than writing one value over another", async () => {
    const transport = new FakePiiAnalysis({ presidio: () => [] });
    const span = spanWith([{ key: "a", value: { stringValue: "Ana Silva" } }]);

    await expect(
      serviceWith({ transport, nativePolicyEnforced: false }).redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "STRICT",
        tenantId: TENANT,
      }),
    ).rejects.toThrow("Incomplete PII batch");
  });

  /** @scenario "A batch answered with the wrong number of results is refused" */
  it("leaves a value the service reports unchanged", async () => {
    const transport = new FakePiiAnalysis({ presidio: () => [null] });
    const span = spanWith([{ key: "a", value: { stringValue: "nothing here" } }]);

    await serviceWith({ transport, nativePolicyEnforced: false }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "STRICT",
      tenantId: TENANT,
    });

    expect(attributeValue(span, "a")).toBe("nothing here");
  });
});

describe("given the analysis method is Google DLP", () => {
  /** @scenario "The DLP fallback masks a finding and honours an exception" */
  it("is never chosen by the service itself, only reached as the Presidio fallback", async () => {
    const transport = new FakePiiAnalysis({ presidioThrows: new Error("presidio down") });
    const span = spanWith([{ key: "a", value: { stringValue: "Ana Silva" } }]);

    await serviceWith({ transport, nativePolicyEnforced: false }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "STRICT",
      tenantId: TENANT,
    });

    expect(transport.dlpCalls).toHaveLength(1);
    expect(attributeValue(span, "a")).toBe("[REDACTED]");
  });

  /** @scenario "The DLP fallback masks a finding and honours an exception" */
  it("carries the policy's exceptions into the fallback, which can honour them", async () => {
    const transport = new FakePiiAnalysis({ presidioThrows: new Error("presidio down") });
    const span = spanWith([{ key: "a", value: { stringValue: "Ana Silva" } }]);

    await serviceWith({
      transport,
      policy: resolvedPolicy({
        pii: { level: "strict", entities: [], exceptPatterns: ["ops@example\\.com"] },
      }),
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(transport.dlpCalls[0]!.exceptPatterns).toEqual(["ops@example\\.com"]);
  });
});

describe("given a service built without a feature-flag service", () => {
  /** @scenario "Nothing resolvable falls back to the analysis-service path unchanged" */
  it("still runs the analysis pass", async () => {
    const transport = new FakePiiAnalysis();
    const span = spanWith([{ key: "a", value: { stringValue: "Ana Silva" } }]);
    const service = OtlpSpanPiiRedactionService.create({
      transport,
      isLangevalsConfigured: async () => true,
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

    expect(transport.presidioCalls).toHaveLength(1);
  });
});

describe("given a span with list and object OTLP attributes", () => {
  /** @scenario "Emails, keys and custom patterns are masked inside list and object attributes at any depth" */
  it("masks emails, keys and custom patterns at any depth across span, events, links and resource while keeping scalar types", async () => {
    const transport = new FakePiiAnalysis();
    const fakeKey = "sk-proj-1234567890abcdefghijklmnop";
    const span = spanWith([
      {
        key: "gen_ai.input.messages",
        value: {
          arrayValue: {
            values: [
              {
                kvlistValue: {
                  values: [
                    { key: "role", value: { stringValue: "user" } },
                    {
                      key: "content",
                      value: {
                        stringValue: `mail alice@example.com key ${fakeKey} token cust_9999`,
                      },
                    },
                    { key: "index", value: { intValue: 1 } },
                    { key: "score", value: { doubleValue: 0.75 } },
                    { key: "cached", value: { boolValue: true } },
                    {
                      key: "meta",
                      value: {
                        kvlistValue: {
                          values: [{ key: "contact", value: { stringValue: "bob@example.com" } }],
                        },
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      },
      {
        key: "ai.prompt.tools",
        value: {
          arrayValue: {
            values: [{ stringValue: '{"email":"cara@example.com"}' }],
          },
        },
      },
    ]);
    span.events = [
      {
        name: "evt",
        timeUnixNano: "1",
        attributes: [
          {
            key: "details",
            value: { arrayValue: { values: [{ stringValue: "dan@example.com" }] } },
          },
        ],
        droppedAttributesCount: 0,
      },
    ];
    span.links = [
      {
        traceId: "t",
        spanId: "s",
        attributes: [
          {
            key: "details",
            value: {
              kvlistValue: { values: [{ key: "tag", value: { stringValue: "cust_8888" } }] },
            },
          },
        ],
        droppedAttributesCount: 0,
      },
    ];
    const resource: OtlpResource = {
      attributes: [
        {
          key: "owners",
          value: { arrayValue: { values: [{ stringValue: "eve@example.com" }] } },
        },
      ],
      droppedAttributesCount: 0,
    };

    await serviceWith({
      transport,
      policy: resolvedPolicy({
        pii: { level: "essential", entities: [], exceptPatterns: [] },
        secrets: { enabled: true, customPatterns: ["cust_\\d+"] },
      }),
    }).redactSpan({
      span,
      resource,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    const msgEntries = span.attributes[0]!.value.arrayValue!.values[0]!.kvlistValue!.values;
    expect(msgEntries[0]!.value.stringValue).toBe("user");
    expect(msgEntries[1]!.value.stringValue).toBe(
      "mail [EMAIL_ADDRESS] key [SECRET] token [SECRET]",
    );
    expect(msgEntries[2]!.value).toEqual({ intValue: 1 });
    expect(msgEntries[3]!.value).toEqual({ doubleValue: 0.75 });
    expect(msgEntries[4]!.value).toEqual({ boolValue: true });
    expect(msgEntries[5]!.value.kvlistValue!.values[0]!.value.stringValue).toBe("[EMAIL_ADDRESS]");
    expect(span.attributes[1]!.value.arrayValue!.values[0]!.stringValue).toBe(
      '{"email":"[EMAIL_ADDRESS]"}',
    );
    expect(span.events[0]!.attributes[0]!.value.arrayValue!.values[0]!.stringValue).toBe(
      "[EMAIL_ADDRESS]",
    );
    expect(span.links[0]!.attributes[0]!.value.kvlistValue!.values[0]!.value.stringValue).toBe(
      "[SECRET]",
    );
    expect(resource.attributes![0]!.value.arrayValue!.values[0]!.stringValue).toBe(
      "[EMAIL_ADDRESS]",
    );
    expect(transport.presidioCalls).toEqual([]);
  });

  /** @scenario "An attribute whose name means a secret is masked whole when its value is a list" */
  it("masks every string inside secret-named list and object attributes whole", async () => {
    const transport = new FakePiiAnalysis();
    const span = spanWith([
      {
        key: "http.request.header.authorization",
        value: {
          arrayValue: {
            values: [
              { stringValue: "Bearer opaque-bearer-value" },
              { stringValue: "plain-opaque-secret" },
              {
                kvlistValue: {
                  values: [
                    { key: "token", value: { stringValue: "nested-secret" } },
                    { key: "count", value: { intValue: 2 } },
                  ],
                },
              },
            ],
          },
        },
      },
      {
        key: "authorization_id",
        value: { arrayValue: { values: [{ stringValue: "auth-record-123" }] } },
      },
    ]);

    await serviceWith({ transport }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    const authValues = span.attributes[0]!.value.arrayValue!.values;
    expect(authValues[0]!.stringValue).toBe("[SECRET]");
    expect(authValues[1]!.stringValue).toBe("[SECRET]");
    expect(authValues[2]!.kvlistValue!.values[0]!.value.stringValue).toBe("[SECRET]");
    expect(authValues[2]!.kvlistValue!.values[1]!.value).toEqual({ intValue: 2 });
    expect(span.attributes[1]!.value.arrayValue!.values[0]!.stringValue).toBe("auth-record-123");
  });

  /** @scenario "Strict analysis redacts names inside list and object attributes" */
  it("sends nested strings to strict analysis, writes results back, and withholds skipped tool messages", async () => {
    const transport = new FakePiiAnalysis({
      presidio: (texts) => texts.map((t) => t.replace("Ana Silva", "[PERSON]")),
    });
    const span = spanWith([
      {
        key: "gen_ai.input.messages",
        value: {
          arrayValue: {
            values: [
              {
                kvlistValue: {
                  values: [
                    { key: "role", value: { stringValue: "user" } },
                    { key: "content", value: { stringValue: "Hello Ana Silva" } },
                  ],
                },
              },
              {
                kvlistValue: {
                  values: [
                    { key: "role", value: { stringValue: "tool" } },
                    { key: "content", value: { stringValue: "Tool saw Ana Silva" } },
                  ],
                },
              },
            ],
          },
        },
      },
    ]);

    await serviceWith({
      transport,
      policy: resolvedPolicy({
        pii: {
          level: "strict",
          entities: [],
          exceptPatterns: [],
          skipCategories: ["tools"],
        },
      }),
    }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(transport.presidioCalls).toHaveLength(1);
    expect(transport.presidioCalls[0]!.texts).toEqual(["user", "Hello Ana Silva"]);
    const msgs = span.attributes[0]!.value.arrayValue!.values;
    expect(msgs[0]!.kvlistValue!.values[1]!.value.stringValue).toBe("Hello [PERSON]");
    expect(msgs[1]!.kvlistValue!.values[1]!.value.stringValue).toBe("Tool saw Ana Silva");
  });
});
