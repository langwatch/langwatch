/** Spec: modules/data-privacy/specs/pii-model-field-scope.feature */
import {
  PII_TRUNCATION_MARKER,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import { createTenantId } from "@langwatch/eventing";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { describe, expect, it } from "vitest";

import { DataPrivacyResolutionFake } from "../../app/__tests__/data-privacy.fixture.ts";
import type { PiiClearing } from "../../rules/pii-analysis.rules.ts";
import { batchCharactersOf } from "../../rules/pii-redaction-model.rules.ts";
import { OtlpSpanPiiRedactionService } from "../otlp-span-pii-redaction.service.ts";
import { DEFAULT_PII_REDACTION_MAX_ATTRIBUTE_LENGTH } from "../pii-redaction-policy.service.ts";

const TENANT = createTenantId("project-bank-classifier");

const SYSTEM_PROMPT = "You classify bank transactions. Escalate to ops@example.com when unsure.";
const TRANSACTION = {
  description: "Card payment AH Amsterdam",
  counterparty: "Jan de Vries",
  amount: 12.5,
  user_name: "Maria Jansen",
  date: "2026-12-01",
  code: "X12",
};

function strictPolicy(pii: Partial<ResolvedDataPrivacy["pii"]>): ResolvedDataPrivacy {
  return {
    ...PLATFORM_DEFAULT_DATA_PRIVACY,
    pii: { ...PLATFORM_DEFAULT_DATA_PRIVACY.pii, level: "strict", ...pii },
  };
}

/** The redaction service over `policy`, with a model that marks every text it reads. */
function serviceFor(
  policy: ResolvedDataPrivacy,
  maxLength: number = DEFAULT_PII_REDACTION_MAX_ATTRIBUTE_LENGTH,
) {
  const calls: string[][] = [];
  const service = OtlpSpanPiiRedactionService.create({
    transport: {
      clearGoogleDlp: async (): Promise<PiiClearing> => ({ kind: "unchanged" }),
      clearPresidio: async ({ texts }: { texts: string[] }) => {
        calls.push([...texts]);
        return texts.map((text) => `[PERSON:${text.length}]`);
      },
      close: async () => undefined,
    },
    isLangevalsConfigured: async () => true,
    isProduction: false,
    nativePolicyEnforced: true,
    dataPrivacy: new DataPrivacyResolutionFake(policy),
    piiRedactionMaxAttributeLength: maxLength,
  });
  return { service, calls };
}

function spanWith(attributes: Record<string, string>): OtlpSpan {
  return {
    traceId: "trace-1",
    spanId: "span-1",
    name: "classify",
    kind: 1,
    startTimeUnixNano: { low: 0, high: 0 },
    endTimeUnixNano: { low: 0, high: 0 },
    attributes: Object.entries(attributes).map(([key, value]) => ({
      key,
      value: { stringValue: value },
    })),
    events: [],
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

function attr(span: OtlpSpan, key: string): string {
  return span.attributes.find((a) => a.key === key)?.value.stringValue ?? "";
}

function classifierSpan(): OtlpSpan {
  return spanWith({
    "gen_ai.system_instructions": SYSTEM_PROMPT,
    "gen_ai.input.messages": JSON.stringify([
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: JSON.stringify(TRANSACTION) },
    ]),
    "gen_ai.output.messages": JSON.stringify([{ role: "assistant", content: "groceries" }]),
  });
}

describe("OtlpSpanPiiRedactionService under a model field rule", () => {
  describe("when the Strict policy lists counterparty and user_name", () => {
    const policy = strictPolicy({ fields: ["counterparty", "user_name"] });

    /** @scenario "The model call is priced on the characters sent" */
    it("sends only the listed values in one call", async () => {
      const { service, calls } = serviceFor(policy);

      await service.redactSpan({
        span: classifierSpan(),
        resource: null,
        piiRedactionLevel: "ESSENTIAL",
        tenantId: TENANT,
      });

      expect(calls).toEqual([["Jan de Vries", "Maria Jansen"]]);
      expect(batchCharactersOf(calls[0]!)).toBe("Jan de VriesMaria Jansen".length);
    });

    /** @scenario "Text outside the listed fields keeps the Essential floor" */
    it("applies the floor to everything else and writes the values back as valid JSON", async () => {
      const { service } = serviceFor(policy);
      const span = classifierSpan();

      await service.redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "ESSENTIAL",
        tenantId: TENANT,
      });

      const instructions = attr(span, "gen_ai.system_instructions");
      expect(instructions).not.toContain("ops@example.com");
      expect(instructions).toContain("You classify bank transactions.");
      const messages = JSON.parse(attr(span, "gen_ai.input.messages")) as { content: string }[];
      expect(JSON.parse(messages[1]!.content)).toEqual({
        ...TRANSACTION,
        counterparty: "[PERSON:12]",
        user_name: "[PERSON:12]",
      });
      expect(attr(span, "gen_ai.output.messages")).toBe(
        JSON.stringify([{ role: "assistant", content: "groceries" }]),
      );
    });

    /** @scenario "A span with no listed field makes no model call" */
    it("makes no model call for a span without the fields", async () => {
      const { service, calls } = serviceFor(policy);

      await service.redactSpan({
        span: spanWith({ "gen_ai.prompt": "Hi there, Maria" }),
        resource: null,
        piiRedactionLevel: "ESSENTIAL",
        tenantId: TENANT,
      });

      expect(calls).toEqual([]);
    });

    /** @scenario "Log records and metric attributes follow the same fields" */
    it("sends only the listed value of a log body", async () => {
      const { service, calls } = serviceFor(policy);
      const log = {
        body: `Classifying {"user_name": "Maria Jansen", "code": "X12"}`,
        attributes: { "gen_ai.prompt": "Hi Maria" },
        resourceAttributes: {},
      };

      await service.redactLog(log, "ESSENTIAL", TENANT);

      expect(calls).toEqual([["Maria Jansen"]]);
      expect(log.body).toBe(`Classifying {"user_name": "[PERSON:12]", "code": "X12"}`);
      expect(log.attributes["gen_ai.prompt"]).toBe("Hi Maria");
    });

    it("sends only the listed value of a metric attribute", async () => {
      const { service, calls } = serviceFor(policy);
      const metric = {
        attributes: { "metadata.user_name": "Maria Jansen", route: "/classify" },
        resourceAttributes: {},
      };

      await service.redactMetricAttributes(metric, "ESSENTIAL", TENANT);

      expect(calls).toEqual([["Maria Jansen"]]);
      expect(metric.attributes["metadata.user_name"]).toBe("[PERSON:12]");
    });
  });

  describe("when the Strict policy skips the system category", () => {
    /** @scenario "A skipped category never reaches the model" */
    it("never sends the system instructions or the system message", async () => {
      const { service, calls } = serviceFor(strictPolicy({ skipCategories: ["system"] }));

      await service.redactSpan({
        span: classifierSpan(),
        resource: null,
        piiRedactionLevel: "ESSENTIAL",
        tenantId: TENANT,
      });

      const sent = calls.flat();
      expect(sent.some((text) => text.includes("You classify"))).toBe(false);
      expect(sent).toContain(JSON.stringify(TRANSACTION));
      expect(sent).toContain(JSON.stringify([{ role: "assistant", content: "groceries" }]));
    });
  });

  describe("when the listed values pass the character budget", () => {
    const policy = strictPolicy({ fields: ["counterparty", "user_name"] });

    /** @scenario "A listed value past the budget keeps its head inside its JSON string" */
    it("sends the first value whole, cuts the second and stores valid JSON for a log body", async () => {
      const { service, calls } = serviceFor(policy, 20);
      const log = {
        body: JSON.stringify({
          user_name: "Maria Jansen",
          counterparty: "Jan de Vries",
          code: "X12",
        }),
        attributes: {},
        resourceAttributes: {},
      };

      await service.redactLog(log, "ESSENTIAL", TENANT);

      expect(calls).toEqual([["Maria Jansen", "Jan de V"]]);
      expect(JSON.parse(log.body)).toEqual({
        user_name: "[PERSON:12]",
        counterparty: `[PERSON:8]${PII_TRUNCATION_MARKER}`,
        code: "X12",
      });
    });

    /** @scenario "A listed value past the budget keeps its head inside its JSON string" */
    it("cuts a span's listed value and keeps the attribute valid JSON", async () => {
      const { service, calls } = serviceFor(policy, 5);
      const span = spanWith({
        "input.value": JSON.stringify({ user_name: "Maria Jansen", code: "X12" }),
      });

      await service.redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "ESSENTIAL",
        tenantId: TENANT,
      });

      expect(calls).toEqual([["Maria"]]);
      expect(JSON.parse(attr(span, "input.value"))).toEqual({
        user_name: `[PERSON:5]${PII_TRUNCATION_MARKER}`,
        code: "X12",
      });
    });
  });

  describe("when the Strict policy names no fields", () => {
    const policy = strictPolicy({});

    /** @scenario "Trace metadata reaches the model with no field rule" */
    it("sends the metadata values and stores no email", async () => {
      const { service, calls } = serviceFor(policy);
      const span = spanWith({
        "langwatch.metadata": JSON.stringify({
          customer_email: "ana@example.com",
          customer_name: "Ana Lima",
        }),
        "metadata.customer_email": "rui@example.com",
        "metadata.customer_name": "Rui Costa",
      });

      await service.redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "ESSENTIAL",
        tenantId: TENANT,
      });

      const sent = calls.flat();
      expect(sent.some((text) => text.includes("Ana Lima"))).toBe(true);
      expect(sent).toContain("Rui Costa");
      const stored = [
        "langwatch.metadata",
        "metadata.customer_email",
        "metadata.customer_name",
      ].map((key) => attr(span, key));
      for (const value of stored) {
        expect(value).not.toBe("");
        for (const clear of ["ana@example.com", "Ana Lima", "rui@example.com", "Rui Costa"]) {
          expect(value).not.toContain(clear);
        }
      }
    });
  });
});
