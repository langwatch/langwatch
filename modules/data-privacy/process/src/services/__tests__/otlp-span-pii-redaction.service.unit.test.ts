import {
  PII_MODEL_MAX_TEXT_CHARACTERS,
  PII_TRUNCATION_MARKER,
  PRIVACY_PII_INCOMPLETE_MARKER_ATTR,
} from "@langwatch/data-privacy-contract";
import type { OtlpResource, OtlpSpan } from "@langwatch/otlp/trace-request";
import { describe, expect, it } from "vitest";

import type { PiiModelRedactionFailure } from "../../rules/pii-redaction-model.rules.ts";
import {
  attributeValue,
  FakePiiModel,
  flagsSaying,
  resolvedPolicy,
  spanServiceWith,
  spanWith,
  strictPolicy,
  TENANT,
} from "./otlp-span-pii-redaction.fixture.ts";

/**
 * Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */

const LIMIT = PII_MODEL_MAX_TEXT_CHARACTERS;

describe("given a tenant whose policy resolves to the essential level", () => {
  /** @scenario "The essential level scrubs in process and calls nothing" */
  it("scrubs personal data in process and never calls the model", async () => {
    const model = new FakePiiModel();
    const span = spanWith([
      { key: "langwatch.input", value: { stringValue: "mail ana@example.com" } },
    ]);

    await spanServiceWith({ model }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(attributeValue(span, "langwatch.input")).toBe("mail [EMAIL_ADDRESS]");
    expect(model.calls).toEqual([]);
    expect(model.configuredAsks).toBe(0);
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

    await spanServiceWith({ model }).redactSpan({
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
  it("runs the native floor first and then asks the model for the rest", async () => {
    const model = new FakePiiModel({ answer: (texts) => texts.map((t) => `${t}|analyzed`) });
    const span = spanWith([
      { key: "langwatch.input", value: { stringValue: "Ana Silva at ana@example.com" } },
    ]);

    await spanServiceWith({ model, policy: strictPolicy() }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]!.texts).toEqual(["Ana Silva at [EMAIL_ADDRESS]"]);
    expect(model.calls[0]!.entities).toBeUndefined();
    expect(model.calls[0]!.projectId).toBe(TENANT);
    expect(model.calls[0]!.recordKey).toBe("trace-1:span-1");
    expect(attributeValue(span, "langwatch.input")).toBe("Ana Silva at [EMAIL_ADDRESS]|analyzed");
  });

  /** @scenario "A policy with exceptions narrows what leaves the process" */
  it("narrows the model call to the strict-only identifiers when the policy has exceptions", async () => {
    const model = new FakePiiModel();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana Silva" } }]);

    await spanServiceWith({ model, policy: strictPolicy(["ops@example\\.com"]) }).redactSpan({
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

    await spanServiceWith({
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
  it("makes no model call when every selection is native", async () => {
    const model = new FakePiiModel();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "ana@example.com" } }]);

    await spanServiceWith({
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

  /** @scenario "A custom level's model-only identifiers go to the PII redaction model too" */
  it("sends a custom level's person names to the model, failing the step when it cannot answer", async () => {
    const model = new FakePiiModel({ failsWith: "not_licensed" });
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana in Berlin" } }]);

    await expect(
      spanServiceWith({
        model,
        isProduction: true,
        policy: resolvedPolicy({
          pii: { level: "custom", entities: ["PERSON"], exceptPatterns: [] },
        }),
      }).redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "ESSENTIAL",
        tenantId: TENANT,
      }),
    ).rejects.toMatchObject({ name: "PiiModelRedactionFailed", reason: "not_licensed" });
    expect(model.calls.map((call) => call.entities)).toEqual([["PERSON"]]);
  });
});

describe("given the per-request level and the resolved policy disagree", () => {
  /** @scenario "The ingestion call may escalate while the policy sits at the default" */
  it("lets the request escalate to strict while the policy is at the platform default", async () => {
    const model = new FakePiiModel();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana Silva" } }]);

    await spanServiceWith({ model }).redactSpan({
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

    await spanServiceWith({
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

describe("given a deployment outside production that names no model", () => {
  /** @scenario "A development stack with no model marks the span rather than hiding the gap" */
  it("keeps the native floor and marks the span incomplete", async () => {
    const model = new FakePiiModel({ configured: false });
    const span = spanWith([
      { key: "langwatch.input", value: { stringValue: "Ana Silva at ana@example.com" } },
    ]);

    await spanServiceWith({ model, policy: strictPolicy() }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(model.calls).toEqual([]);
    expect(attributeValue(span, PRIVACY_PII_INCOMPLETE_MARKER_ATTR)).toBe("strict");
    expect(attributeValue(span, "langwatch.input")).toBe("Ana Silva at [EMAIL_ADDRESS]");
  });

  /** @scenario "A development stack with no model marks the span rather than hiding the gap" */
  it("stamps the marker once however many times a span passes through", async () => {
    const model = new FakePiiModel({ configured: false });
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana Silva" } }]);
    const service = spanServiceWith({ model, policy: strictPolicy() });

    for (let pass = 0; pass < 2; pass += 1) {
      await service.redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "ESSENTIAL",
        tenantId: TENANT,
      });
    }

    expect(
      span.attributes.filter((a) => a.key === PRIVACY_PII_INCOMPLETE_MARKER_ATTR),
    ).toHaveLength(1);
  });
});

describe("given a strict span the model cannot answer", () => {
  const reasons: PiiModelRedactionFailure[] = [
    "not_configured",
    "not_licensed",
    "not_accepted",
    "error",
    "timeout",
    "throttled",
    "breaker_open",
  ];

  for (const reason of reasons) {
    /** @scenario "A Strict span the model cannot answer fails its step and is never stored" */
    it(`throws ${reason} in production and leaves no value as the model would have cleared it`, async () => {
      const model = new FakePiiModel({ failsWith: reason });
      const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana Silva" } }]);

      await expect(
        spanServiceWith({ model, isProduction: true, policy: strictPolicy() }).redactSpan({
          span,
          resource: null,
          piiRedactionLevel: "ESSENTIAL",
          tenantId: TENANT,
        }),
      ).rejects.toMatchObject({ name: "PiiModelRedactionFailed", reason });
      expect(attributeValue(span, PRIVACY_PII_INCOMPLETE_MARKER_ATTR)).toBeUndefined();
    });
  }

  /** @scenario "A Strict span the model cannot answer fails its step and is never stored" */
  it("fails the same way on a development stack with a model configured", async () => {
    const model = new FakePiiModel({ failsWith: "timeout" });
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana Silva" } }]);

    await expect(
      spanServiceWith({ model, isProduction: false, policy: strictPolicy() }).redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "ESSENTIAL",
        tenantId: TENANT,
      }),
    ).rejects.toMatchObject({ name: "PiiModelRedactionFailed", reason: "timeout" });
    expect(model.calls).toHaveLength(1);
    expect(attributeValue(span, PRIVACY_PII_INCOMPLETE_MARKER_ATTR)).toBeUndefined();
  });

  /** @scenario "A Strict span the model cannot answer fails its step and is never stored" */
  it("asks the model and nothing else in production, without asking whether it is configured", async () => {
    const model = new FakePiiModel({ configured: false, failsWith: "not_configured" });
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana Silva" } }]);

    await expect(
      spanServiceWith({ model, isProduction: true, policy: strictPolicy() }).redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "ESSENTIAL",
        tenantId: TENANT,
      }),
    ).rejects.toMatchObject({ reason: "not_configured" });
    expect(model.configuredAsks).toBe(0);
    expect(model.calls).toHaveLength(1);
  });
});

describe("given the span's policy cannot be loaded", () => {
  /** @scenario "A policy that cannot be read fails the step instead of redacting less" */
  it("throws so the queue retries, and calls no model", async () => {
    const model = new FakePiiModel();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "ana@example.com" } }]);

    await expect(
      spanServiceWith({ model, policy: new Error("database down") }).redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "STRICT",
        tenantId: TENANT,
      }),
    ).rejects.toThrow();
    expect(model.calls).toEqual([]);
    expect(attributeValue(span, "langwatch.input")).toBe("ana@example.com");
  });
});

describe("given native enforcement is off or the span has no tenant", () => {
  /** @scenario "Without enforcement or a tenant the request's own level applies" */
  it("runs the floor at the request's level with secrets left as they were", async () => {
    const model = new FakePiiModel();
    const span = spanWith([
      { key: "langwatch.input", value: { stringValue: "ana@example.com" } },
      { key: "langwatch.token", value: { stringValue: "sk-proj-abcdefghijklmnopqrstuvwxyz0123" } },
    ]);

    await spanServiceWith({ model, nativePolicyEnforced: false }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(attributeValue(span, "langwatch.input")).toBe("[EMAIL_ADDRESS]");
    expect(attributeValue(span, "langwatch.token")).toBe("sk-proj-abcdefghijklmnopqrstuvwxyz0123");
    expect(model.calls).toEqual([]);
  });

  /** @scenario "Without enforcement or a tenant the request's own level applies" */
  it("sends a Strict request with no tenant to the model with no project, which refuses it", async () => {
    const model = new FakePiiModel({ failsWith: "no_project" });
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "Ana Silva" } }]);

    await expect(
      spanServiceWith({ model, isProduction: true }).redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "STRICT",
      }),
    ).rejects.toMatchObject({ reason: "no_project" });
    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]!.projectId).toBeUndefined();
  });

  /** @scenario "Without enforcement or a tenant the request's own level applies" */
  it("redacts nothing at the DISABLED level", async () => {
    const model = new FakePiiModel();
    const span = spanWith([{ key: "langwatch.input", value: { stringValue: "ana@example.com" } }]);

    await spanServiceWith({ model, nativePolicyEnforced: false }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "DISABLED",
      tenantId: TENANT,
    });

    expect(model.calls).toEqual([]);
    expect(attributeValue(span, "langwatch.input")).toBe("ana@example.com");
  });
});

describe("given the operations kill switch for strict redaction is on", () => {
  it("skips the model call, keeps the native floor and stamps no marker", async () => {
    const model = new FakePiiModel();
    const span = spanWith([
      { key: "langwatch.input", value: { stringValue: "Ana Silva at ana@example.com" } },
    ]);

    await spanServiceWith({
      model,
      policy: strictPolicy(),
      featureFlags: flagsSaying(true),
    }).redactSpan({ span, resource: null, piiRedactionLevel: "ESSENTIAL", tenantId: TENANT });

    expect(model.calls).toEqual([]);
    expect(attributeValue(span, "langwatch.input")).toBe("Ana Silva at [EMAIL_ADDRESS]");
    expect(attributeValue(span, PRIVACY_PII_INCOMPLETE_MARKER_ATTR)).toBeUndefined();
  });
});

describe("given a service built without a feature-flag service", () => {
  it("still runs the model pass", async () => {
    const model = new FakePiiModel();
    const span = spanWith([{ key: "a", value: { stringValue: "Ana Silva" } }]);

    await spanServiceWith({ model, policy: strictPolicy(), featureFlags: null }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(model.calls).toHaveLength(1);
  });
});

describe("given a strict span past the model's character limit", () => {
  /** @scenario "A span past 1,000,000 characters keeps its first 1,000,000 redacted and the rest truncated" */
  it("sends the first 1,000,000 characters and stores the rest as the truncation marker", async () => {
    const model = new FakePiiModel({ answer: (texts) => texts.map((t) => t.toUpperCase()) });
    const head = "a".repeat(LIMIT - 10);
    const crossing = "Ana Silva went to Berlin and back";
    const after = "Bob Jones lives here";
    const span = spanWith([
      { key: "first", value: { stringValue: head } },
      { key: "crossing", value: { stringValue: crossing } },
      { key: "after", value: { stringValue: after } },
    ]);

    await spanServiceWith({ model, policy: strictPolicy() }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(model.sentTexts().join("").length).toBe(LIMIT);
    expect(model.sentTexts()).toEqual([head, "Ana Silva "]);
    expect(attributeValue(span, "first")).toBe(head.toUpperCase());
    expect(attributeValue(span, "crossing")).toBe("ANA SILVA " + PII_TRUNCATION_MARKER);
    expect(attributeValue(span, "after")).toBe(PII_TRUNCATION_MARKER);
  });

  /** @scenario "A span past 1,000,000 characters keeps its first 1,000,000 redacted and the rest truncated" */
  it("counts the status message and the resource after the attributes", async () => {
    const model = new FakePiiModel({ answer: (texts) => texts.map(() => "[PERSON]") });
    const span = spanWith([{ key: "first", value: { stringValue: "a".repeat(LIMIT) } }]);
    span.status = { message: "Ana Silva failed", code: 2 } as OtlpSpan["status"];
    const resource: OtlpResource = {
      attributes: [{ key: "host.user", value: { stringValue: "Bob Jones" } }],
      droppedAttributesCount: 0,
    };

    await spanServiceWith({ model, policy: strictPolicy() }).redactSpan({
      span,
      resource,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(model.calls[0]!.texts).toHaveLength(1);
    expect(span.status?.message).toBe(PII_TRUNCATION_MARKER);
    expect(resource.attributes![0]!.value.stringValue).toBe(PII_TRUNCATION_MARKER);
  });

  /** @scenario "A span past 1,000,000 characters keeps its first 1,000,000 redacted and the rest truncated" */
  it("sends a span of exactly 1,000,000 characters whole", async () => {
    const model = new FakePiiModel({ answer: (texts) => texts.map((t) => t) });
    const span = spanWith([{ key: "first", value: { stringValue: "a".repeat(LIMIT) } }]);

    await spanServiceWith({ model, policy: strictPolicy() }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(attributeValue(span, "first")).toBe("a".repeat(LIMIT));
  });

  /** @scenario "The span budget never splits a surrogate pair" */
  it("keeps a pair whose first half is the last character in budget out of what is sent", async () => {
    const model = new FakePiiModel({ answer: (texts) => texts.map((t) => t) });
    const value = "a".repeat(LIMIT - 1) + "😀" + "tail";
    const span = spanWith([{ key: "first", value: { stringValue: value } }]);

    await spanServiceWith({ model, policy: strictPolicy() }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(model.calls[0]!.texts[0]).toBe("a".repeat(LIMIT - 1));
    expect(attributeValue(span, "first")).toBe("a".repeat(LIMIT - 1) + PII_TRUNCATION_MARKER);
  });

  /** @scenario "A span past 1,000,000 characters keeps its first 1,000,000 redacted and the rest truncated" */
  it("falls back to the platform limit when the configured one is not a usable number", async () => {
    const model = new FakePiiModel();
    const span = spanWith([{ key: "a", value: { stringValue: "Ana Silva" } }]);

    await spanServiceWith({
      model,
      policy: strictPolicy(),
      maxAttributeLength: Number.NaN,
    }).redactSpan({ span, resource: null, piiRedactionLevel: "ESSENTIAL", tenantId: TENANT });

    expect(model.calls[0]!.texts).toEqual(["Ana Silva"]);
  });
});

describe("given a strict log record or metric point past the model's character limit", () => {
  /** @scenario "Log records and metric points are truncated the same way" */
  it("redacts the log's first 1,000,000 characters and truncates the rest", async () => {
    const model = new FakePiiModel({ answer: (texts) => texts.map((t) => t.toUpperCase()) });
    const log = {
      body: "a".repeat(LIMIT - 5),
      attributes: { note: "Ana Silva here", later: "Bob Jones" },
      resourceAttributes: {},
    };

    await spanServiceWith({ model, policy: strictPolicy() }).redactLog(log, "ESSENTIAL", TENANT);

    expect(model.sentTexts().join("").length).toBe(LIMIT);
    expect(log.body).toBe("A".repeat(LIMIT - 5));
    expect(log.attributes.note).toBe("ANA S" + PII_TRUNCATION_MARKER);
    expect(log.attributes.later).toBe(PII_TRUNCATION_MARKER);
  });

  /** @scenario "Log records and metric points are truncated the same way" */
  it("redacts a metric point's first 1,000,000 characters and truncates the rest", async () => {
    const model = new FakePiiModel({ answer: (texts) => texts.map((t) => t.toUpperCase()) });
    const metric = {
      attributes: { first: "a".repeat(LIMIT), second: "Ana Silva" },
      resourceAttributes: { host: "Bob Jones" },
    };

    await spanServiceWith({ model, policy: strictPolicy() }).redactMetricAttributes(
      metric,
      "ESSENTIAL",
      TENANT,
    );

    expect(metric.attributes.first).toBe("A".repeat(LIMIT));
    expect(metric.attributes.second).toBe(PII_TRUNCATION_MARKER);
    expect(metric.resourceAttributes.host).toBe(PII_TRUNCATION_MARKER);
  });
});

describe("given the model answers with the wrong number of results", () => {
  /** @scenario "A batch answered with the wrong number of results is refused" */
  it("refuses the span rather than writing one value over another", async () => {
    const model = new FakePiiModel({ answer: () => [] });
    const span = spanWith([{ key: "a", value: { stringValue: "Ana Silva" } }]);

    await expect(
      spanServiceWith({ model, policy: strictPolicy() }).redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "ESSENTIAL",
        tenantId: TENANT,
      }),
    ).rejects.toThrow();
    expect(attributeValue(span, "a")).toBe("Ana Silva");
  });

  /** @scenario "A batch answered with the wrong number of results is refused" */
  it("leaves a value the model reports unchanged", async () => {
    const model = new FakePiiModel({ answer: () => [null] });
    const span = spanWith([{ key: "a", value: { stringValue: "nothing here" } }]);

    await spanServiceWith({ model, policy: strictPolicy() }).redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "ESSENTIAL",
      tenantId: TENANT,
    });

    expect(attributeValue(span, "a")).toBe("nothing here");
  });
});
