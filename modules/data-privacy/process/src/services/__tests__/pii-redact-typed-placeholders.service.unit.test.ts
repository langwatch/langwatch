import { PII_MAPPING_ID_PATTERN, piiRedactInputSchema } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { restorePlaceholders } from "../../rules/pii-typed-placeholder.rules.ts";
import { PiiRedactService } from "../pii-redact.service.ts";
import { PresidioRedactionService } from "../presidio-redaction.service.ts";
import { modelAnswerTo } from "./pii-redact.fixture.ts";

function setup() {
  const model = PresidioRedactionService.create({
    presidio: { detect: async (input) => modelAnswerTo(input) },
    metrics: { analysisCalled: () => {}, analysisObserved: () => {}, analysisFinished: () => {} },
    timeoutMs: 1_000,
    method: "pii_redaction_model",
  });
  const service = PiiRedactService.create({
    model,
    routing: { redactApiRoutingOf: async () => ({ kind: "model", organizationId: "org-1", priced: true }) },
    spend: { record: async () => {} },
    log: { info: () => {}, warn: () => {} },
  });
  return (body: unknown) =>
    service.redact({ ...piiRedactInputSchema.parse(body), projectId: "project-1" });
}

describe("PiiRedactService with typed placeholders", () => {
  describe("given a user message that already holds [NAME_1]", () => {
    /** @scenario "A typed placeholder in the user's message comes back escaped" */
    it("answers it escaped, beside the model's own placeholder", async () => {
      const redact = setup();

      const result = await redact({
        messages: [{ role: "user", content: "I am Bob, send the parcel to [NAME_1]" }],
        mapping: { "[NAME_1]": "Alice" },
      });

      expect(result.messages?.[0]?.content).toBe(
        "I am [NAME_2], send the parcel to [NAME_1_LITERAL]",
      );
      expect(result.mapping).toEqual({ "[NAME_1]": "Alice", "[NAME_2]": "Bob" });
      expect(result.entities).toEqual([
        expect.objectContaining({ placeholder: "[NAME_2]", start: 5, end: 8 }),
      ]);
    });

    /** @scenario "A tool call that copies the typed placeholder never gets the real value" */
    it("restores a tool call that copies it to the literal text, not the real name", async () => {
      const redact = setup();

      const result = await redact({
        messages: [{ role: "user", content: "Write to [NAME_1] at the office" }],
        mapping: { "[NAME_1]": "Alice" },
      });
      const seen = String(result.messages?.[0]?.content);
      const copied = seen.match(/\[NAME_1[A-Z_]*\]/)?.[0] ?? "";
      const toolArguments = JSON.stringify({ to: copied });

      const restored = restorePlaceholders({ text: toolArguments, mapping: result.mapping });

      expect(JSON.parse(restored)).toEqual({ to: "[NAME_1]" });
      expect(restored).not.toContain("Alice");
    });

    it("still restores the model's own placeholder in the same tool call", async () => {
      const redact = setup();

      const result = await redact({ texts: ["Dave asked about [NAME_1]"] });
      const restored = restorePlaceholders({
        text: result.texts?.[0] ?? "",
        mapping: result.mapping,
      });

      expect(result.texts).toEqual(["[NAME_1] asked about [NAME_1_LITERAL]"]);
      expect(restored).toBe("Dave asked about [NAME_1]");
    });
  });

  describe("given text that was already escaped", () => {
    /** @scenario "Text that was already escaped stays one level apart" */
    it("comes back as typed after redact and restore", async () => {
      const redact = setup();

      const result = await redact({ texts: ["[NAME_1_LITERAL]"] });

      expect(result.texts).toEqual(["[NAME_1_LITERAL_LITERAL]"]);
      expect(restorePlaceholders({ text: result.texts?.[0] ?? "", mapping: result.mapping })).toBe(
        "[NAME_1_LITERAL]",
      );
    });
  });

  describe("given no mapping id", () => {
    /** @scenario "A request without a mapping id gets a new random one" */
    it("issues a different random mapping id per request", async () => {
      const redact = setup();

      const first = await redact({ texts: ["Alice"] });
      const second = await redact({ texts: ["Alice"] });

      expect(first.mappingId).toMatch(PII_MAPPING_ID_PATTERN);
      expect(second.mappingId).toMatch(PII_MAPPING_ID_PATTERN);
      expect(first.mappingId).not.toBe(second.mappingId);
    });
  });

  describe("given the mapping id of an earlier answer", () => {
    /** @scenario "A request that sends a mapping id back keeps it" */
    it("answers the same mapping id", async () => {
      const redact = setup();
      const earlier = await redact({ texts: ["Alice"] });

      const next = await redact({
        texts: ["Alice and Bob"],
        mapping: earlier.mapping,
        mappingId: earlier.mappingId,
      });

      expect(next.mappingId).toBe(earlier.mappingId);
      expect(next.texts).toEqual(["[NAME_1] and [NAME_2]"]);
    });

    it("refuses a mapping id that is not one the API issues", () => {
      expect(() => piiRedactInputSchema.parse({ texts: ["a"], mappingId: "anything" })).toThrow();
    });
  });
});
