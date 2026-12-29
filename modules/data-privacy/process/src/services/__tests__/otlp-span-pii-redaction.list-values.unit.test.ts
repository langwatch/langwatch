/**
 * Text inside list and object attribute values is scrubbed by the rules a text attribute gets.
 * Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */
import { EMPTY_AUDIENCE, type ResolvedDataPrivacy } from "@langwatch/data-privacy-contract";
import { createTenantId } from "@langwatch/eventing";
import type {
  OtlpAnyValue,
  OtlpKeyValue,
  OtlpResource,
  OtlpSpan,
} from "@langwatch/otlp/trace-request";
import { SECRETS_REDACTION_MARKER } from "@langwatch/redaction";
import { describe, expect, it, vi } from "vitest";

import { DataPrivacyResolutionFake } from "../../app/__tests__/data-privacy.fixture.ts";
import type { PiiClearing } from "../../rules/pii-analysis.rules.ts";
import { OtlpSpanPiiRedactionService } from "../otlp-span-pii-redaction.service.ts";
import type { PiiAnalysisService } from "../pii-analysis.service.ts";

const TENANT = createTenantId("project-web-app");
const EMAIL = "jane@example.com";
const KEY = "sk-proj-AAAAAAAAAAAAAAAAAAAAAAAA";

const cat = () => ({ disposition: "capture" as const, audience: { ...EMPTY_AUDIENCE } });

/** "names-only" is a Custom rule that ticks names alone, with secrets redaction off. */
type Level = "disabled" | "essential" | "strict" | "names-only";

function policyAt(level: Level, skipCategories: ("system" | "tools")[] = []): ResolvedDataPrivacy {
  const pii =
    level === "names-only"
      ? { level: "custom" as const, entities: ["PERSON"], exceptPatterns: [], skipCategories }
      : { level, entities: [], exceptPatterns: [], skipCategories };
  return {
    categories: { input: cat(), output: cat(), system: cat(), tools: cat() },
    pii,
    secrets: {
      enabled: level !== "disabled" && level !== "names-only",
      customPatterns: ["ACME-[0-9]{4}"],
    },
    customAttributes: [],
  };
}

function makeService(
  level: Level,
  skipCategories: ("system" | "tools")[] = [],
  isPolicyReadable = true,
) {
  const analysed = vi.fn(async (texts: string[]): Promise<(string | null)[]> =>
    texts.map((text) => text.replace("Ana Silva", "[PERSON]")),
  );
  const transport: Pick<PiiAnalysisService, "clearGoogleDlp" | "clearPresidio" | "close"> = {
    clearGoogleDlp: async (): Promise<PiiClearing> => ({ kind: "unchanged" }),
    clearPresidio: async ({ texts }) => analysed(texts),
    close: async () => undefined,
  };
  const service = OtlpSpanPiiRedactionService.create({
    transport,
    isProduction: false,
    nativePolicyEnforced: true,
    piiRedactionMaxAttributeLength: 250_000,
    dataPrivacy: isPolicyReadable
      ? new DataPrivacyResolutionFake(policyAt(level, skipCategories))
      : { getResolvedForProject: () => Promise.reject(new Error("policy store down")) },
  });

  return { service, sent: () => analysed.mock.calls.flatMap(([texts]) => texts) };
}

const text = (value: string): OtlpAnyValue => ({ stringValue: value });
const list = (...values: OtlpAnyValue[]): OtlpAnyValue => ({ arrayValue: { values } });
const object = (entries: Record<string, OtlpAnyValue>): OtlpAnyValue => ({
  kvlistValue: { values: Object.entries(entries).map(([key, value]) => ({ key, value })) },
});

function spanWith(attributes: OtlpKeyValue[]): OtlpSpan {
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

async function redact({
  span,
  resource = null,
  level = "essential",
  skipCategories = [],
}: {
  span: OtlpSpan;
  resource?: OtlpResource | null;
  level?: Level;
  skipCategories?: ("system" | "tools")[];
}) {
  const { service, sent } = makeService(level, skipCategories);
  await service.redactSpan({ span, resource, piiRedactionLevel: "ESSENTIAL", tenantId: TENANT });
  return { sent };
}

const valueOf = (attributes: readonly OtlpKeyValue[], key: string) =>
  attributes.find((attribute) => attribute.key === key)?.value;

describe("given the essential level and a span whose attribute values are lists and objects", () => {
  /** @scenario "Text inside a list or an object attribute is scrubbed like a text attribute" */
  it("masks emails, keys and custom patterns inside them, at any depth, and keeps numbers, booleans and shape", async () => {
    const span = spanWith([
      {
        key: "gen_ai.input.messages",
        value: list(
          object({
            role: text("user"),
            parts: list(object({ type: text("text"), content: text(`mail ${EMAIL} key ${KEY}`) })),
          }),
        ),
      },
      {
        key: "ai.prompt.tools",
        value: list(text(JSON.stringify({ name: "lookup", description: `mail ${EMAIL}` }))),
      },
      {
        key: "acme.request",
        value: object({
          user: object({
            email: text(EMAIL),
            age: { intValue: 42 },
            vip: { boolValue: true },
            score: { doubleValue: 1.5 },
          }),
          tags: list(text("ticket ACME-1234"), { intValue: 7 }),
        }),
      },
    ]);

    await redact({ span });

    expect(valueOf(span.attributes, "gen_ai.input.messages")).toEqual(
      list(
        object({
          role: text("user"),
          parts: list(
            object({ type: text("text"), content: text("mail [EMAIL_ADDRESS] key [SECRET]") }),
          ),
        }),
      ),
    );
    expect(valueOf(span.attributes, "ai.prompt.tools")).toEqual(
      list(text(JSON.stringify({ name: "lookup", description: "mail [EMAIL_ADDRESS]" }))),
    );
    expect(valueOf(span.attributes, "acme.request")).toEqual(
      object({
        user: object({
          email: text("[EMAIL_ADDRESS]"),
          age: { intValue: 42 },
          vip: { boolValue: true },
          score: { doubleValue: 1.5 },
        }),
        tags: list(text("ticket [SECRET]"), { intValue: 7 }),
      }),
    );
  });

  /** @scenario "Text inside a list or an object attribute is scrubbed like a text attribute" */
  it("scrubs list values on events, links and the resource too", async () => {
    const span = spanWith([]);
    span.events = [
      {
        name: "acme.note",
        timeUnixNano: "1",
        attributes: [{ key: "acme.payload", value: list(object({ note: text(EMAIL) })) }],
        droppedAttributesCount: 0,
      },
    ];
    span.links = [
      {
        traceId: "t",
        spanId: "s",
        attributes: [{ key: "acme.refs", value: list(text(KEY)) }],
        droppedAttributesCount: 0,
      },
    ];
    const resource: OtlpResource = {
      attributes: [{ key: "acme.owners", value: list(text(EMAIL)) }],
      droppedAttributesCount: 0,
    };

    await redact({ span, resource });

    expect(span.events[0]!.attributes[0]!.value).toEqual(
      list(object({ note: text("[EMAIL_ADDRESS]") })),
    );
    expect(span.links[0]!.attributes[0]!.value).toEqual(list(text("[SECRET]")));
    expect(resource.attributes![0]!.value).toEqual(list(text("[EMAIL_ADDRESS]")));
  });

  /** @scenario "Text inside a list or an object attribute is scrubbed like a text attribute" */
  it("reads a key name inside an object the way it reads an attribute name", async () => {
    const span = spanWith([
      { key: "acme.config", value: object({ password: text("hunter2-not-a-shape") }) },
    ]);

    await redact({ span });

    expect(valueOf(span.attributes, "acme.config")).toEqual(object({ password: text("[SECRET]") }));
  });

  /** @scenario "An attribute whose name means a secret is masked whole when its value is a list or an object" */
  it.each(["essential", "strict"] as const)(
    "masks every text below an entry whose name means a secret, at the %s level",
    async (level) => {
      const span = spanWith([
        {
          key: "acme.config",
          value: object({ password: object({ note: text("hunter2"), size: { intValue: 7 } }) }),
        },
      ]);

      const { sent } = await redact({ span, level });

      expect(valueOf(span.attributes, "acme.config")).toEqual(
        object({ password: object({ note: text("[SECRET]"), size: { intValue: 7 } }) }),
      );
      expect(sent().join(" ")).not.toContain("hunter2");
    },
  );

  /** @scenario "A list or an object with nothing to mask is stored as sent" */
  it("leaves a list or an object with nothing to mask exactly as it arrived", async () => {
    const sent = object({
      count: { intValue: "9007199254740993" },
      ok: { boolValue: true },
      ratio: { doubleValue: 0.25 },
      words: list(text("hello"), text("world")),
    });
    const span = spanWith([{ key: "acme.clean", value: structuredClone(sent) }]);

    await redact({ span });

    expect(valueOf(span.attributes, "acme.clean")).toEqual(sent);
  });
});

describe("given an attribute whose name means a secret", () => {
  /** @scenario "An attribute whose name means a secret is masked whole when its value is a list or an object" */
  it.each([
    ["a list", "http.request.header.authorization", list(text(`Bearer ${KEY}`))],
    ["an object", "Authorization", object({ scheme: text("Bearer"), token: text("plain") })],
  ])("masks %s whole, as the text one is", async (_kind, key, value) => {
    const span = spanWith([
      { key, value },
      { key: "plain.authorization", value: text(`Bearer ${KEY}`) },
    ]);

    await redact({ span });

    expect(valueOf(span.attributes, key)).toEqual(valueOf(span.attributes, "plain.authorization"));
    expect(valueOf(span.attributes, key)).toEqual(text("[SECRET]"));
  });
});

describe("given a list nested deeper than the walk follows", () => {
  /** @scenario "A value nested too deep to walk is masked, never stored or sent unscanned" */
  it.each(["essential", "strict"] as const)(
    "masks the part past the limit whole at the %s level and sends none of it",
    async (level) => {
      let deep: OtlpAnyValue = object({ password: text("hunter2"), mail: text(EMAIL) });
      for (let depth = 0; depth < 70; depth++) deep = list(deep);
      const span = spanWith([{ key: "acme.deep", value: list(text(`shallow ${EMAIL}`), deep) }]);

      const { sent } = await redact({ span, level });

      const stored = JSON.stringify(valueOf(span.attributes, "acme.deep"));
      expect(stored).not.toContain("hunter2");
      expect(stored).not.toContain(EMAIL);
      expect(stored).toContain("shallow [EMAIL_ADDRESS]");
      expect(sent().join(" ")).not.toContain("hunter2");
    },
  );
});

describe("given a policy with personal data and secrets redaction both off", () => {
  /** @scenario "A list or an object with nothing to mask is stored as sent" */
  it("stores lists, a secret-named list and a part past the depth limit exactly as sent", async () => {
    let deep: OtlpAnyValue = object({ password: text("hunter2"), mail: text(EMAIL) });
    for (let depth = 0; depth < 70; depth++) deep = list(deep);
    const sent = [
      { key: "acme.deep", value: deep },
      { key: "http.request.header.authorization", value: list(text(`Bearer ${KEY}`)) },
      { key: "acme.request", value: object({ email: text(EMAIL), age: { intValue: 42 } }) },
    ];
    const span = spanWith(structuredClone(sent));

    await redact({ span, level: "disabled" });

    expect(span.attributes).toEqual(sent);
  });
});

describe("given a list of many short texts", () => {
  /** @scenario "Text inside a list or an object attribute is scrubbed like a text attribute" */
  it("gives the event loop turns while it reads them and still scrubs every one", async () => {
    const values = Array.from({ length: 2_000 }, (_, i) => text(`tag ${i} ${EMAIL}`));
    const span = spanWith([{ key: "acme.tags", value: list(...values) }]);
    let turns = 0;
    const ticker = setInterval(() => (turns += 1), 0);

    await redact({ span });
    clearInterval(ticker);

    const stored = valueOf(span.attributes, "acme.tags")?.arrayValue?.values ?? [];
    expect(stored).toHaveLength(2_000);
    expect(JSON.stringify(stored)).not.toContain(EMAIL);
    expect(turns).toBeGreaterThan(0);
  });
});

describe("given the strict level", () => {
  /** @scenario "The strict level reads text inside lists and objects" */
  it("sends the text inside a list to the analysis and writes its answer back in place", async () => {
    const span = spanWith([
      {
        key: "gen_ai.input.messages",
        value: list(object({ role: text("user"), content: text(`Ana Silva at ${EMAIL}`) })),
      },
    ]);

    const { sent } = await redact({ span, level: "strict" });

    expect(sent()).toContain("Ana Silva at [EMAIL_ADDRESS]");
    expect(valueOf(span.attributes, "gen_ai.input.messages")).toEqual(
      list(object({ role: text("user"), content: text("[PERSON] at [EMAIL_ADDRESS]") })),
    );
  });
});

describe("given a Custom rule that only ticks names, with secrets redaction off", () => {
  /** @scenario "A value nested too deep to walk is masked, never stored or sent unscanned" */
  it("masks a part past the depth limit while the model reads the texts above it", async () => {
    let deep: OtlpAnyValue = object({ mail: text(EMAIL) });
    for (let depth = 0; depth < 70; depth++) deep = list(deep);
    const span = spanWith([{ key: "acme.request", value: list(text("Ana Silva"), deep) }]);

    const { sent } = await redact({ span, level: "names-only" });

    expect(sent()).toContain("Ana Silva");
    expect(JSON.stringify(span.attributes)).not.toContain(EMAIL);
    expect(JSON.stringify(span.attributes)).toContain(SECRETS_REDACTION_MARKER);
  });
});

describe("given the strict level and a skipped category", () => {
  /** @scenario "Under a field rule or a skipped category, text inside lists keeps the floor only" */
  it("sends no text of a list under a skipped key or of a list conversation to the model", async () => {
    const span = spanWith([
      {
        key: "gen_ai.system_instructions",
        value: list(object({ type: text("text"), content: text("Secret instructions") })),
      },
      {
        key: "gen_ai.input.messages",
        value: list(
          object({ role: text("system"), content: text("Secret instructions") }),
          object({ role: text("user"), content: text(`hi Ana Silva at ${EMAIL}`) }),
        ),
      },
    ]);

    const { sent } = await redact({ span, level: "strict", skipCategories: ["system"] });

    expect(sent().join(" ")).not.toContain("Secret instructions");
    expect(JSON.stringify(span.attributes)).not.toContain(EMAIL);
  });
});

describe("given a policy that cannot be read", () => {
  /** @scenario "Text inside lists reaches the model only after the in-process floor" */
  it("sends no text inside a list to the analysis service", async () => {
    const { service, sent } = makeService("strict", [], false);
    const span = spanWith([
      { key: "acme.config", value: object({ password: object({ note: text("hunter2") }) }) },
      { key: "plain", value: text("Ana Silva") },
    ]);

    await service.redactSpan({
      span,
      resource: null,
      piiRedactionLevel: "STRICT",
      tenantId: TENANT,
    });

    expect(sent()).toContain("Ana Silva");
    expect(sent().join(" ")).not.toContain("hunter2");
  });
});
