/**
 * @vitest-environment node
 * A span's listed values go to the model as one text, and repeated values are not sent again.
 * Spec: modules/data-privacy/specs/pii-model-field-scope.feature
 */
import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import { createTenantId } from "@langwatch/eventing";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { describe, expect, it } from "vitest";

import { DataPrivacyResolutionFake } from "../../app/__tests__/data-privacy.fixture.ts";
import { MemoryPiiPieceAnswerRepository } from "../../repositories/memory/memory.pii-piece-answer.repository.ts";
import { OtlpSpanPiiRedactionService } from "../otlp-span-pii-redaction.service.ts";
import { DEFAULT_PII_REDACTION_MAX_ATTRIBUTE_LENGTH } from "../pii-redaction-policy.service.ts";
import {
  PROJECT_ID,
  PRESIDIO_MASK,
  presidioAnswer,
  setup,
} from "./pii-redaction-model.split-setup.fixture.ts";
import type { FakeTurn, PlantedValue } from "./pii-redaction-split.fixture.ts";

const TENANT = createTenantId(PROJECT_ID);
const FIELDS = ["description", "counterparty", "user_name", "city", "reference", "note"];
const SYSTEM_PROMPT =
  "You classify bank transactions for the support team. Answer with a category.";

const person = (value: string): PlantedValue => ({ value, entity: "PERSON", score: 0.9 });

function strictPolicy(fields: string[]): ResolvedDataPrivacy {
  return {
    ...PLATFORM_DEFAULT_DATA_PRIVACY,
    pii: { ...PLATFORM_DEFAULT_DATA_PRIVACY.pii, level: "strict", fields },
  };
}

/** A redaction service over the real model graph of `setup`, with a field rule. */
function spanRedaction({
  planted = [],
  fields = FIELDS,
  turnOf,
  memory = MemoryPiiPieceAnswerRepository.create(),
}: {
  planted?: PlantedValue[];
  fields?: string[];
  turnOf?: (texts: readonly string[]) => FakeTurn;
  memory?: MemoryPiiPieceAnswerRepository;
} = {}) {
  const process = setup({ planted, pieceAnswers: memory, singleTurnOf: turnOf });
  const service = OtlpSpanPiiRedactionService.create({
    transport: process.analysis,
    isLangevalsConfigured: async () => true,
    isProduction: false,
    nativePolicyEnforced: true,
    dataPrivacy: new DataPrivacyResolutionFake(strictPolicy(fields)),
    piiRedactionMaxAttributeLength: DEFAULT_PII_REDACTION_MAX_ATTRIBUTE_LENGTH,
  });
  const redact = async (turn: Record<string, unknown>, spanId = "span-1") => {
    const span = classifierSpan({ turn, spanId });
    await service.redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "STRICT",
      tenantId: TENANT,
    });
    return userTurnOf(span);
  };
  return { process, redact };
}

function classifierSpan({
  turn,
  spanId,
}: {
  turn: Record<string, unknown>;
  spanId: string;
}): OtlpSpan {
  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: JSON.stringify(turn) },
  ];
  return {
    traceId: `trace-${spanId}`,
    spanId,
    name: "classify",
    kind: 1,
    startTimeUnixNano: { low: 0, high: 0 },
    endTimeUnixNano: { low: 0, high: 0 },
    attributes: [
      { key: "gen_ai.input.messages", value: { stringValue: JSON.stringify(messages) } },
    ],
    events: [],
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

/** The stored user turn, read back as JSON from the stored messages. */
function userTurnOf(span: OtlpSpan): Record<string, unknown> {
  const stored = span.attributes[0]?.value.stringValue ?? "[]";
  const messages = JSON.parse(stored) as { role: string; content: string }[];
  return JSON.parse(messages[1]?.content ?? "{}") as Record<string, unknown>;
}

/** A bank transaction turn shaped like the ones the field rule was made for: six listed keys. */
function transaction(n: number): Record<string, unknown> {
  return {
    description: `Card payment ${n} at the supermarket on the corner`,
    counterparty: `Jan de Vries ${n % 7}`,
    user_name: "Maria Jansen",
    city: "Amsterdam",
    reference: `invoice ${1000 + n}`,
    note: n % 2 === 0 ? "paid on time" : "paid late, reminder sent",
    amount: 12.5 + n,
    date: "2026-12-01",
  };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("OtlpSpanPiiRedactionService packing a span's listed values", () => {
  describe("when a span's user turn holds six listed keys", () => {
    /** @scenario "A span's listed values reach the model as one text in one call" */
    it("sends one call with one text, a line per value, and masks each value in place", async () => {
      const { process, redact } = spanRedaction({
        planted: [person("Jan de Vries"), person("Maria Jansen")],
      });

      const stored = await redact(transaction(3));

      expect(process.single.calls).toHaveLength(1);
      expect(process.single.calls[0]).toHaveLength(1);
      const lines = process.single.calls[0]![0]!.split("\n");
      expect(lines).toEqual([
        "description: Card payment 3 at the supermarket on the corner",
        "counterparty: Jan de Vries 3",
        "user_name: Maria Jansen",
        "city: Amsterdam",
        "reference: invoice 1003",
        "note: paid late, reminder sent",
      ]);
      expect(stored).toEqual({
        ...transaction(3),
        counterparty: "[PERSON] 3",
        user_name: "[PERSON]",
      });
    });
  });

  describe("when the model answers the packed text with offsets that do not place", () => {
    /** @scenario "A packed answer that does not place goes to Presidio" */
    it("clears the whole batch with Presidio and stores no value raw", async () => {
      const { process, redact } = spanRedaction({
        planted: [person("Maria Jansen")],
        turnOf: () => "lie",
      });
      process.presidio.answerWith(presidioAnswer(6));

      const stored = await redact(transaction(1));

      expect(process.fallbacks).toEqual(["unplaceable"]);
      expect(process.presidioCalls()).toHaveLength(1);
      expect(stored.user_name).toBe(PRESIDIO_MASK);
    });
  });

  describe("when the next span carries the same values under the same fields", () => {
    /** @scenario "A listed value answered in the last day is not sent again under the same field" */
    it("makes no model call and masks the values as before", async () => {
      const { process, redact } = spanRedaction({ planted: [person("Maria Jansen")] });

      const first = await redact(transaction(2), "span-1");
      await settled();
      const second = await redact(transaction(2), "span-2");

      expect(process.single.calls).toHaveLength(1);
      expect(second).toEqual(first);
      expect(second.user_name).toBe("[PERSON]");
    });

    /** @scenario "A listed value answered in the last day is not sent again under the same field" */
    it("sends only the values not answered before", async () => {
      const { process, redact } = spanRedaction({ planted: [person("Maria Jansen")] });

      await redact(transaction(2), "span-1");
      await settled();
      await redact({ ...transaction(2), reference: "invoice 77" }, "span-2");

      expect(process.single.calls[1]).toEqual(["reference: invoice 77"]);
    });
  });

  describe("when a short value was answered under another field", () => {
    /** @scenario "A short listed value is never reused for the same text outside its field" */
    it("sends it again under its own field", async () => {
      const { process, redact } = spanRedaction({ fields: ["country", "first_name"] });

      await redact({ country: "Jordan" }, "span-1");
      await settled();
      await redact({ first_name: "Jordan" }, "span-2");

      expect(process.single.calls).toEqual([["country: Jordan"], ["first_name: Jordan"]]);
    });
  });

  describe("when a short line of a multi-line value was answered clean before", () => {
    /** @scenario "A short line of a multi-line listed value is never reused" */
    it("sends that line again with the rest of the value", async () => {
      const { process, redact } = spanRedaction({ fields: ["note"] });

      await redact({ note: "Trip to:\nJordan" }, "span-1");
      await settled();
      await redact({ note: "Contact:\nJordan" }, "span-2");

      expect(process.single.calls[1]).toEqual(["note: Contact:\nJordan"]);
    });

    /** @scenario "A short line of a multi-line listed value is never reused" */
    it("never reuses the short line when the value's other line has no letter or digit", async () => {
      const { process, redact } = spanRedaction({ fields: ["note"] });

      await redact({ note: "[]\nJordan" }, "span-1");
      await settled();
      await redact({ note: "Jordan" }, "span-2");

      expect(process.single.calls[1]).toEqual(["note: Jordan"]);
    });
  });

  describe("given 200 spans shaped like the field rule's traffic", () => {
    /** @scenario "A span's listed values reach the model as one text in one call" */
    it("reads one model text per span instead of one per value, and holds repeated spans", async () => {
      const { process, redact } = spanRedaction({
        planted: [person("Jan de Vries"), person("Maria Jansen")],
      });

      for (let n = 0; n < 200; n++) {
        // Every other span repeats an earlier transaction, as retries and re-runs do.
        await redact(transaction(n % 2 === 0 ? n : n - 1), `span-${n}`);
        await settled();
      }

      const calls = process.single.calls.length;
      const modelTexts = process.single.calls.reduce((total, call) => total + call.length, 0);
      // Without packing each of a span's six values was a text of its own, in a call per span.
      expect({ calls, modelTexts }).toEqual({ calls: 100, modelTexts: 100 });
    });
  });
});
