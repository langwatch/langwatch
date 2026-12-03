/**
 * @vitest-environment node
 * A public PII call refuses a model failure or an unreadable answer before any charge, and never
 * dresses up a failure that is not the model's. Spec: specs/ai-gateway/pii-endpoints.feature
 */
import { describe, expect, it, vi } from "vitest";

import { PiiGatewayCallService } from "../pii-gateway-call.service.ts";

const CALL = {
  organizationId: "org-1",
  projectId: "project-1",
  requestKey: "call-1",
  text: "Maria Lopez asked about her order.",
};

function serviceOver(answer: () => Promise<{ findings: unknown; anonymized: unknown }>) {
  const record = vi.fn(async () => {});
  const service = PiiGatewayCallService.create({
    model: { answer: vi.fn(answer) },
    acceptance: { isAccepted: async () => true },
    featureFlags: {
      isEnabled: async (key: string) => key === "release_pii_redaction_model_enabled",
    },
    selfHosted: false,
    spend: { record },
    now: () => 0,
  });
  return { service, record };
}

describe("PiiGatewayCallService", () => {
  describe("when the model answers findings outside the public shape", () => {
    // supports: "A detect call the model could not answer is not charged"
    it.each([
      ["a fractional offset", [{ entity_type: "PERSON", start: 0.5, end: 4, score: 0.9 }]],
      ["an empty entity type", [{ entity_type: "", start: 0, end: 4, score: 0.9 }]],
      ["a negative offset", [{ entity_type: "PERSON", start: -1, end: 4, score: 0.9 }]],
    ])("refuses %s with hosted_service_unavailable and charges nothing", async (_, findings) => {
      const { service, record } = serviceOver(async () => ({ findings, anonymized: "x" }));

      await expect(service.detect(CALL)).rejects.toMatchObject({
        code: "hosted_service_unavailable",
        httpStatus: 503,
      });
      expect(record).not.toHaveBeenCalled();
    });
  });

  describe("when the call fails for a reason that is not the model's", () => {
    // supports: "A PII call the model failed on is not charged"
    it("lets the original failure through unchanged and charges nothing", async () => {
      const outage = new Error("connection pool exhausted");
      const { service, record } = serviceOver(async () => {
        throw outage;
      });

      await expect(service.redact(CALL)).rejects.toBe(outage);
      expect(record).not.toHaveBeenCalled();
    });
  });

  describe("when the model times out", () => {
    // supports: "A PII call the model failed on is not charged"
    it("refuses with hosted_service_unavailable and charges nothing", async () => {
      const { service, record } = serviceOver(async () => {
        throw new DOMException("the model took too long", "AbortError");
      });

      await expect(service.redact(CALL)).rejects.toMatchObject({
        code: "hosted_service_unavailable",
      });
      expect(record).not.toHaveBeenCalled();
    });
  });
});
