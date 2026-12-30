/**
 * When a project's privacy policy cannot be read, the analysis service still answers, and the
 * national IDs a check digit proves are masked first, needing no policy.
 * Spec: specs/data-privacy/pii-redaction.feature
 */
import { createTenantId } from "@langwatch/eventing";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { describe, expect, it } from "vitest";

import type { DataPrivacyResolutionService } from "../data-privacy-resolution.service.ts";
import { OtlpSpanPiiRedactionService } from "../otlp-span-pii-redaction.service.ts";
import { type PiiAnalysisService, PresidioNotUsedError } from "../pii-analysis.service.ts";
import { DEFAULT_PII_REDACTION_MAX_ATTRIBUTE_LENGTH } from "../pii-redaction-policy.service.ts";

const TENANT = createTenantId("project-web-app");
const TEXT = "Aadhaar 2345 6789 0124, CPF 123.456.789-09, mail ana@example.com";

/** A policy store that cannot be read. */
const unreadable: Pick<DataPrivacyResolutionService, "getResolvedForProject"> = {
  getResolvedForProject: async () => {
    throw new Error("policy store unavailable");
  },
};

/** The redaction service over an analysis service that leaves every text as it was sent. */
function makeService({ isAnalysisUsed = true } = {}) {
  const sent: string[] = [];
  const transport: Pick<PiiAnalysisService, "clearGoogleDlp" | "clearPresidio" | "close"> = {
    clearGoogleDlp: async () => ({ kind: "unchanged" }),
    clearPresidio: async ({ texts }) => {
      if (!isAnalysisUsed) throw new PresidioNotUsedError("not used");
      sent.push(...texts);
      return texts.map(() => null);
    },
    close: async () => undefined,
  };
  const service = OtlpSpanPiiRedactionService.create({
    transport,
    isProduction: false,
    nativePolicyEnforced: true,
    piiRedactionMaxAttributeLength: DEFAULT_PII_REDACTION_MAX_ATTRIBUTE_LENGTH,
    dataPrivacy: unreadable,
  });
  return { service, sent };
}

function spanWith(input: string): OtlpSpan {
  return {
    traceId: "abc123",
    spanId: "def456",
    name: "test-span",
    kind: 1,
    startTimeUnixNano: { low: 0, high: 0 },
    endTimeUnixNano: { low: 0, high: 0 },
    attributes: [{ key: "input", value: { stringValue: input } }],
    events: [],
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

const MASKED = "Aadhaar [IN_AADHAAR], CPF [BR_CPF], mail ana@example.com";

describe("given a project whose privacy policy cannot be read", () => {
  describe("when a strict span holds an Aadhaar number and a CPF", () => {
    /** @scenario "National IDs are masked even when the project's policy cannot be read" */
    it("masks both before the analysis service sees the text", async () => {
      const { service, sent } = makeService();
      const span = spanWith(TEXT);

      await service.redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "STRICT",
        tenantId: TENANT,
      });

      expect(span.attributes[0]?.value.stringValue).toBe(MASKED);
      expect(sent).toEqual([MASKED]);
    });
  });

  describe("when a log record and a metric point hold them", () => {
    /** @scenario "National IDs are masked even when the project's policy cannot be read" */
    it("masks both in the log body and the metric attribute", async () => {
      const { service } = makeService();
      const log = { body: TEXT, attributes: {}, resourceAttributes: {} };
      const metric = { attributes: { "app.note": TEXT }, resourceAttributes: {} };

      await service.redactLog(log, "STRICT", TENANT);
      await service.redactMetricAttributes(metric, "STRICT", TENANT);

      expect(log.body).toBe(MASKED);
      expect(metric.attributes["app.note"]).toBe(MASKED);
    });
  });

  describe("when LangWatch checks a span, a log record and a metric point itself", () => {
    /** @scenario "Secrets are masked when the project's policy cannot be read and LangWatch checks the text itself" */
    it.each([
      ["of two words", "correct horse"],
      ["that looks like an identifier", "0d3c8a51-6b7e-4f20-9a14-5e8f1b2c7d60"],
    ])("masks a password %s by its name, and a bearer token", async (_, secret) => {
      const { service } = makeService({ isAnalysisUsed: false });
      const token = "Authorization: Bearer abc123token456xyz";
      const attributes = () => ({ "db.password": secret, "app.note": token });
      const masked = { "db.password": "[SECRET]", "app.note": "Authorization: Bearer [SECRET]" };
      const span = spanWith(token);
      span.attributes.push({ key: "db.password", value: { stringValue: secret } });
      const log = { body: token, attributes: attributes(), resourceAttributes: {} };
      const metric = { attributes: attributes(), resourceAttributes: {} };

      await service.redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "ESSENTIAL",
        tenantId: TENANT,
      });
      await service.redactLog(log, "ESSENTIAL", TENANT);
      await service.redactMetricAttributes(metric, "ESSENTIAL", TENANT);

      const [note, password] = span.attributes;
      expect([note?.value.stringValue, password?.value.stringValue]).toEqual([
        masked["app.note"],
        masked["db.password"],
      ]);
      expect(log).toMatchObject({ body: masked["app.note"], attributes: masked });
      expect(metric.attributes).toEqual(masked);
    });
  });

  describe("when a span value is longer than the native engine reads", () => {
    /** @scenario "The unread-policy pass reads a long value to its end and only on the check digit" */
    it("masks a CPF at its end", async () => {
      const { service } = makeService();
      const padding = "a".repeat(260_000);
      const span = spanWith(`${padding} CPF 123.456.789-09`);

      await service.redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "STRICT",
        tenantId: TENANT,
      });

      expect(span.attributes[0]?.value.stringValue).toBe(`${padding} CPF [BR_CPF]`);
    });
  });

  describe("when the word Aadhaar stands beside a number whose check digit fails", () => {
    /** @scenario "The unread-policy pass reads a long value to its end and only on the check digit" */
    it("leaves the number for the analysis service", async () => {
      const { service, sent } = makeService();
      const span = spanWith("Aadhaar 2345 6789 0125");

      await service.redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "STRICT",
        tenantId: TENANT,
      });

      expect(sent).toEqual(["Aadhaar 2345 6789 0125"]);
    });
  });

  describe("when the span asks for no redaction", () => {
    it("leaves the numbers as they were", async () => {
      const { service } = makeService();
      const span = spanWith(TEXT);

      await service.redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "DISABLED",
        tenantId: TENANT,
      });

      expect(span.attributes[0]?.value.stringValue).toBe(TEXT);
    });
  });
});
