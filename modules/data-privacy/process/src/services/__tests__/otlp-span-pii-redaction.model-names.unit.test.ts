/**
 * The name detector reads a bare model id (`claude-sonnet-4-6`) as a first name, so model,
 * provider and tool names are spared name and place detection only.
 * Spec: specs/data-privacy/pii-redaction.feature
 */
import { EMPTY_AUDIENCE, type ResolvedDataPrivacy } from "@langwatch/data-privacy-contract";
import { createTenantId, type TenantId } from "@langwatch/eventing";
import type { OtlpKeyValue, OtlpSpan } from "@langwatch/otlp/trace-request";
import { describe, expect, it } from "vitest";

import {
  FakePiiModel,
  type ModelCall,
  spanServiceWith,
} from "./otlp-span-pii-redaction.fixture.ts";

const TENANT = createTenantId("project-web-app");

const PROSE_THAT_MUST_BE_ANALYSED = "the ticket was raised by Jane Doe in Berlin";

const cat = () => ({ disposition: "capture" as const, audience: { ...EMPTY_AUDIENCE } });

const STRICT_POLICY: ResolvedDataPrivacy = {
  categories: { input: cat(), output: cat(), system: cat(), tools: cat() },
  pii: { level: "strict", entities: [], exceptPatterns: [] },
  secrets: { enabled: true, customPatterns: [] },
  customAttributes: [],
};

/** Whether a call looks for people, by its entity list (none means every strict one). */
const asksForNames = (call: ModelCall): boolean => (call.entities ?? ["PERSON"]).includes("PERSON");

/**
 * A redaction service over a PII model double. `submittedForNames()` is every string sent to a
 * call that looks for people without being flagged to have name findings dropped.
 */
function makeService({
  policy = STRICT_POLICY,
  nativePolicyEnforced = true,
}: { policy?: ResolvedDataPrivacy; nativePolicyEnforced?: boolean } = {}) {
  const detector = { namesAll: false };
  const model = new FakePiiModel({
    answer: (texts, call) =>
      texts.map((_, i) =>
        detector.namesAll && asksForNames(call) && !call.spareNamesAndPlaces?.[i]
          ? "[PERSON]"
          : null,
      ),
  });
  const service = spanServiceWith({ model, policy, nativePolicyEnforced });
  const submitted = (): string[] => model.sentTexts();
  const submittedForNames = (): string[] =>
    model.calls.flatMap((call) =>
      asksForNames(call) ? call.texts.filter((_, i) => !call.spareNamesAndPlaces?.[i]) : [],
    );
  const sparedNames = (text: string): boolean | undefined => {
    for (const call of model.calls) {
      const i = call.texts.indexOf(text);
      if (i >= 0) return call.spareNamesAndPlaces?.[i] ?? false;
    }
    return undefined;
  };
  const callHolding = (text: string): ModelCall | undefined =>
    model.calls.find((call) => call.texts.includes(text));
  /** The name detector reads every string as a person, the way it reads a bare model id. */
  const namesEverything = () => {
    detector.namesAll = true;
  };
  return {
    service,
    model,
    submitted,
    submittedForNames,
    sparedNames,
    callHolding,
    namesEverything,
  };
}

function spanWith(attributes: Record<string, string>): OtlpSpan {
  const attrs: OtlpKeyValue[] = Object.entries(attributes).map(([key, value]) => ({
    key,
    value: { stringValue: value },
  }));
  return {
    traceId: "abc123",
    spanId: "def456",
    name: "test-span",
    kind: 1,
    startTimeUnixNano: { low: 0, high: 0 },
    endTimeUnixNano: { low: 0, high: 0 },
    attributes: attrs,
    events: [],
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

function attr(span: OtlpSpan, key: string): string | undefined {
  return span.attributes.find((a) => a.key === key)?.value.stringValue ?? undefined;
}

const strict = (
  span: OtlpSpan,
  { tenantId }: { tenantId: TenantId | undefined } = { tenantId: TENANT },
) => ({
  span,
  resource: null,
  piiRedactionLevel: "STRICT" as const,
  ...(tenantId ? { tenantId } : {}),
});

describe("given a model or tool name attribute", () => {
  /** @scenario "A model or tool name attribute is never redacted as a name" */
  it.each([
    ["ai.model.id", "claude-sonnet-4-6"],
    ["ai.response.model", "claude-sonnet-4-6"],
    ["gen_ai.request.model", "claude-sonnet-4-6"],
    ["gen_ai.response.model", "claude-haiku-4-5-20251001"],
    ["ai.model.provider", "anthropic.messages"],
    ["gen_ai.system", "anthropic"],
    ["gen_ai.provider.name", "anthropic"],
    ["llm.model_name", "anthropic/claude-sonnet-4"],
    ["ai.toolCall.name", "getWeatherForecast"],
    ["gen_ai.tool.name", "search_documents"],
  ])("drops name findings on %s = %s and stores it unchanged", async (key, value) => {
    const { service, model, submittedForNames, sparedNames, namesEverything } = makeService();
    namesEverything();
    const span = spanWith({ [key]: value, "app.support_note": PROSE_THAT_MUST_BE_ANALYSED });

    await service.redactSpan(strict(span));

    expect(submittedForNames()).toContain(PROSE_THAT_MUST_BE_ANALYSED);
    expect(submittedForNames()).not.toContain(value);
    expect(sparedNames(value)).toBe(true);
    expect(model.calls).toHaveLength(1);
    expect(attr(span, key)).toBe(value);
    expect(attr(span, "app.support_note")).toBe("[PERSON]");
  });

  it("still submits the same model id under an unreserved name", async () => {
    const { service, submittedForNames } = makeService();

    await service.redactSpan(strict(spanWith({ "app.preferred_model": "claude-sonnet-4-6" })));

    expect(submittedForNames()).toContain("claude-sonnet-4-6");
  });

  /** @scenario "Prose written under a model name attribute is still sent for analysis" */
  it("still submits prose written under a model name", async () => {
    const { service, submittedForNames } = makeService();

    await service.redactSpan(strict(spanWith({ "gen_ai.request.model": "Jane Doe" })));

    expect(submittedForNames()).toContain("Jane Doe");
  });

  /** @scenario "An email address written under a model name attribute is still redacted" */
  it("still redacts an email address written under a model name", async () => {
    const { service, submitted } = makeService();
    const span = spanWith({ "ai.model.id": "jane@example.com" });

    await service.redactSpan(strict(span));

    expect(attr(span, "ai.model.id")).toBe("[EMAIL_ADDRESS]");
    expect(submitted()).not.toContain("jane@example.com");

    // With no tenant the floor runs at the request's level, so the model still never sees it.
    const untenanted = makeService();
    const bare = spanWith({ "ai.model.id": "jane@example.com" });
    await untenanted.service.redactSpan(strict(bare, { tenantId: undefined }));
    expect(untenanted.submitted()).not.toContain("jane@example.com");
    expect(attr(bare, "ai.model.id")).toBe("[EMAIL_ADDRESS]");
  });

  /** @scenario "A phone number written under a model name attribute is still redacted" */
  it("still redacts a phone number written under a model name", async () => {
    const { service } = makeService();
    const span = spanWith({ "ai.model.id": "+1-234-567-8901" });

    await service.redactSpan(strict(span));

    expect(attr(span, "ai.model.id")).toBe("[PHONE_NUMBER]");
  });

  /** @scenario "Without a resolved policy a model name attribute is still scanned for other identifiers" */
  it.each([
    ["no tenant", { tenantId: undefined, nativePolicyEnforced: true }],
    ["native enforcement off", { tenantId: TENANT, nativePolicyEnforced: false }],
  ] as const)(
    "still asks the model for every strict identifier in a model name attribute (%s)",
    async (_why, { tenantId, nativePolicyEnforced }) => {
      const { service, callHolding, sparedNames } = makeService({ nativePolicyEnforced });
      const span = spanWith({ "ai.model.id": "claude-sonnet-4-6" });

      await service.redactSpan(strict(span, { tenantId }));

      const call = callHolding("claude-sonnet-4-6");
      expect(call?.entities).toBeUndefined();
      expect(sparedNames("claude-sonnet-4-6")).toBe(true);
      expect(attr(span, "ai.model.id")).toBe("claude-sonnet-4-6");
    },
  );

  it("spares a model name on a log record the same way", async () => {
    const { service, submitted, submittedForNames } = makeService();
    const log = {
      body: "",
      attributes: { "gen_ai.request.model": "claude-sonnet-4-6" },
      resourceAttributes: {},
    };

    await service.redactLog(log, "STRICT", TENANT);

    expect(submittedForNames()).not.toContain("claude-sonnet-4-6");
    expect(submitted()).toContain("claude-sonnet-4-6");
    expect(log.attributes["gen_ai.request.model"]).toBe("claude-sonnet-4-6");
  });

  /** @scenario "A model name attribute is still scanned for the non-name identifiers a custom level selects" */
  it("still scans a model name attribute for a model-only identifier under a custom level", async () => {
    const { service, callHolding, submittedForNames, sparedNames } = makeService({
      policy: {
        ...STRICT_POLICY,
        pii: { level: "custom", entities: ["PERSON", "AU_MEDICARE"], exceptPatterns: [] },
        secrets: { enabled: false, customPatterns: [] },
      },
    });

    await service.redactSpan(strict(spanWith({ "ai.model.id": "claude-sonnet-4-6" })));

    expect(callHolding("claude-sonnet-4-6")?.entities).toContain("AU_MEDICARE");
    expect(sparedNames("claude-sonnet-4-6")).toBe(true);
    expect(submittedForNames()).not.toContain("claude-sonnet-4-6");
  });

  /** @scenario "A model name attribute is not submitted when only names are selected" */
  it("does not submit a model name attribute when a custom level selects only names", async () => {
    const { service, submitted, namesEverything } = makeService({
      policy: {
        ...STRICT_POLICY,
        pii: { level: "custom", entities: ["PERSON"], exceptPatterns: [] },
        secrets: { enabled: false, customPatterns: [] },
      },
    });
    namesEverything();
    const span = spanWith({ "ai.model.id": "claude-sonnet-4-6" });

    await service.redactSpan(strict(span));

    expect(submitted()).not.toContain("claude-sonnet-4-6");
    expect(attr(span, "ai.model.id")).toBe("claude-sonnet-4-6");
  });

  /** @scenario "A model name attribute costs no extra analysis request" */
  it("sends a model name and the rest of the span in one call", async () => {
    const { service, model } = makeService();
    const span = spanWith({
      "ai.model.id": "claude-sonnet-4-6",
      "app.support_note": PROSE_THAT_MUST_BE_ANALYSED,
    });

    await service.redactSpan(strict(span));

    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]?.texts).toEqual(
      expect.arrayContaining(["claude-sonnet-4-6", PROSE_THAT_MUST_BE_ANALYSED]),
    );
  });
});
