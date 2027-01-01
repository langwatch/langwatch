/**
 * The attributes a trace's customer, user and thread are read from, taken from the tables the
 * trace is built by. Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import { METADATA_SUBKEY_PREFIXES } from "@langwatch/redaction/identifier-holdout";
import { ATTR_KEYS } from "@langwatch/span-normalisation";
import { traceAttributeSources } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { locallyMaskedText } from "../pii-local-check.rules.ts";

const IDS = [
  {
    kind: "customer",
    attribute: "langwatch.customer_id",
    fields: ["customer_id", "customerId"],
    id: "CUST-1042",
  },
  {
    kind: "user",
    attribute: "langwatch.user_id",
    fields: ["user_id", "userId"],
    id: "USER-1042",
  },
  {
    kind: "thread",
    attribute: "gen_ai.conversation.id",
    fields: ["thread_id", "threadId"],
    id: "THREAD-1042",
  },
] as const;

/** The prefixes a metadata field travels under, one attribute each. */
const PREFIXES = ["", "metadata.", ...METADATA_SUBKEY_PREFIXES, ATTR_KEYS.MASTRA_METADATA_PREFIX];

/** The attributes that hold the whole metadata as one JSON object. */
const OBJECTS = ["metadata", ...METADATA_SUBKEY_PREFIXES.map((prefix) => prefix.slice(0, -1))];

const names = IDS.flatMap(({ attribute, fields, id }) =>
  [
    attribute,
    ...traceAttributeSources({ attribute }),
    ...PREFIXES.flatMap((prefix) => fields.map((field) => `${prefix}${field}`)),
  ].map((attributeName) => ({ attributeName, id })),
);

const objects = IDS.flatMap(({ fields, id }) =>
  OBJECTS.flatMap((attributeName) =>
    fields.flatMap((field) => [
      { attributeName, id, text: JSON.stringify({ [field]: id }) },
      { attributeName, id, text: JSON.stringify({ title: "Order [draft", [field]: id }, null, 2) },
    ]),
  ),
);

const strict = ({ attributeName, text }: { attributeName: string; text: string }) =>
  locallyMaskedText({
    item: { text, isNameExempt: false, attributeName },
    scope: { level: "STRICT" },
    hasNativeFloor: true,
    segmenter: new Intl.Segmenter("zh", { granularity: "word" }),
  });

describe("given the attributes a trace is grouped by", () => {
  it("reads them from the tables the trace is built by", () => {
    for (const { attribute } of IDS) {
      expect(traceAttributeSources({ attribute }).length).toBeGreaterThan(4);
    }
  });

  /** @scenario "Fields that are no personal number stay readable" */
  it.each(names)("keeps the id under $attributeName under Strict", async (name) => {
    expect(await strict({ attributeName: name.attributeName, text: name.id })).toBe(name.id);
  });

  /** @scenario "Fields that are no personal number stay readable" */
  it.each(objects)(
    "keeps the id in $text under $attributeName",
    async ({ attributeName, text }) => {
      expect(await strict({ attributeName, text })).toBe(text);
    },
  );
});
