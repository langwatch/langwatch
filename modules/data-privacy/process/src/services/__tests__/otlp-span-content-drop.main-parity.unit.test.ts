import {
  codingAgentSpanContentKeys,
  codingAgentSpanEventContentKeys,
} from "@langwatch/coding-agent-contract";
import {
  CHAT_ARRAY_KEYS,
  CONTENT_KEY_CATALOG,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  stripRolesFromChatArrayJson,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { describe, expect, it } from "vitest";

import { isIndexedDroppedKey } from "../../rules/otlp-content-strip.rules.ts";
import { indexedTurnMatcher } from "../../rules/otlp-indexed-turns.rules.ts";
import { OtlpSpanContentDropService } from "../otlp-span-content-drop.service.ts";
import {
  OWN_DATA_SPANS,
  RESULT_MARKER,
  TEXT_MARKER,
  TOOL_CALL_FORMATS,
  spanOf,
  type ToolCallFormat,
} from "./tool-call-formats.fixture.ts";

/** Spec: modules/data-privacy/specs/span-content-drop.feature */

/** Own lists main emptied by their shape alone, which the branch keeps on purpose. */
const KEPT_ON_PURPOSE: ReadonlySet<string> = new Set([
  "Own list shaped like tool calls (plain input)",
  "Own list shaped like tool calls (langwatch.input json)",
  "Own rows with a role field (plain output)",
]);

const TOOL_ROLES = new Set(["tool", "function"]);

const json = (value: unknown) => JSON.stringify(value);
const toolTurn = { role: "tool", tool_call_id: "c1", content: RESULT_MARKER };

/** Shapes main removes a tool turn from that no single format above spells. */
const MAIN_SHAPES: readonly ToolCallFormat[] = [
  {
    name: "Chat list with a refusal turn on an agent step (input.value)",
    spanName: "agent",
    attributes: {
      "langwatch.span.type": "agent",
      "input.value": json([
        { role: "user", content: `ask ${TEXT_MARKER}` },
        { role: "assistant", refusal: "no" },
        toolTurn,
      ]),
    },
    hasText: true,
  },
  {
    name: "Chat list with human and ai roles on an agent step (input.value)",
    spanName: "agent",
    attributes: {
      "langwatch.span.type": "agent",
      "input.value": json([
        { role: "human", content: `ask ${TEXT_MARKER}` },
        { role: "ai", content: "looking" },
        toolTurn,
      ]),
    },
    hasText: true,
  },
  {
    name: "Numbered turns with role tool on a step that is not a model step",
    spanName: "chain",
    attributes: {
      "langwatch.span.type": "chain",
      "langwatch.input.0.role": "user",
      "langwatch.input.0.content": `ask ${TEXT_MARKER}`,
      "langwatch.input.1.role": "tool",
      "langwatch.input.1.content": RESULT_MARKER,
      "langwatch.input.2.role": "function",
      "langwatch.input.2.content": RESULT_MARKER,
    },
    hasText: true,
  },
  {
    name: "A tool turn without a message field beside a user turn (input.value)",
    spanName: "agent",
    attributes: {
      "langwatch.span.type": "agent",
      "input.value": json([
        { role: "user", content: `ask ${TEXT_MARKER}` },
        { role: "tool", name: "lookup_order", output: RESULT_MARKER },
      ]),
    },
    hasText: true,
  },
  {
    name: "LlamaIndex messages with blocks (input.value)",
    spanName: "agent",
    attributes: {
      "langwatch.span.type": "agent",
      "input.value": json([
        { role: "user", blocks: [{ block_type: "text", text: `ask ${TEXT_MARKER}` }] },
        {
          role: "tool",
          additional_kwargs: { tool_call_id: "c1" },
          blocks: [{ block_type: "text", text: RESULT_MARKER }],
        },
      ]),
    },
    hasText: true,
  },
  {
    name: "Tool calls beside a wrapped message (gen_ai.output.messages)",
    spanName: "chat gpt-5",
    attributes: {
      "gen_ai.request.model": "gpt-5",
      "gen_ai.output.messages": json([
        {
          message: { role: "assistant", content: `ok ${TEXT_MARKER}` },
          tool_calls: [{ id: "c1", function: { name: "f", arguments: RESULT_MARKER } }],
        },
      ]),
    },
    hasText: true,
  },
  {
    name: "A value wrapper without a type (gen_ai.input.messages)",
    spanName: "chat gpt-5",
    attributes: {
      "gen_ai.request.model": "gpt-5",
      "gen_ai.input.messages": json({
        value: [{ role: "user", content: `ask ${TEXT_MARKER}` }, toolTurn],
      }),
    },
    hasText: true,
  },
];

/**
 * Main's tool drop as it was before this change (origin/main f4c17b45679), rebuilt from the same
 * unchanged contract and rule functions: the tools keys, numbered tool turns under any chat key,
 * and the role strip on every chat-array key.
 */
function mainToolDrop(span: OtlpSpan): void {
  const keys = new Set(CONTENT_KEY_CATALOG.tools);
  const pass = (
    attributes: OtlpSpan["attributes"],
    agentKeys: Readonly<Record<string, readonly string[]>>,
  ): OtlpSpan["attributes"] => {
    const dropped = new Set(keys);
    for (const [key, gates] of Object.entries(agentKeys))
      if (gates.includes("tools")) dropped.add(key);
    const inTurn = indexedTurnMatcher({ attributes, roles: TOOL_ROLES, stripToolCalls: true });

    return attributes
      .filter(({ key }) => !inTurn(key) && !dropped.has(key) && !isIndexedDroppedKey(key, dropped))
      .map((attr) => {
        const json = attr.value?.stringValue;
        if (!CHAT_ARRAY_KEYS.has(attr.key) || typeof json !== "string") return attr;
        const result = stripRolesFromChatArrayJson(json, TOOL_ROLES, true);

        return result.kind === "stripped" ? { ...attr, value: { stringValue: result.json } } : attr;
      });
  };
  const spanName = span.name;
  span.attributes = pass(span.attributes, codingAgentSpanContentKeys({ spanName }));
  for (const event of span.events) {
    event.attributes = pass(
      event.attributes,
      codingAgentSpanEventContentKeys({ spanName, eventName: event.name }),
    );
  }
}

const dropsTools: ResolvedDataPrivacy = {
  ...PLATFORM_DEFAULT_DATA_PRIVACY,
  categories: {
    ...PLATFORM_DEFAULT_DATA_PRIVACY.categories,
    tools: { ...PLATFORM_DEFAULT_DATA_PRIVACY.categories.tools, disposition: "drop" },
  },
};

const service = OtlpSpanContentDropService.create({
  dataPrivacy: { getResolvedForProject: () => Promise.reject(new Error("not resolved here")) },
  nativePolicyEnforced: true,
});

/** How many times each text and number appears in a span, JSON values read through. */
function leafCounts(span: OtlpSpan): Map<string, number> {
  const counts = new Map<string, number>();
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      counts.set(value, (counts.get(value) ?? 0) + 1);
      try {
        const parsed: unknown = JSON.parse(value);
        if (typeof parsed === "object" && parsed !== null) visit(parsed);
      } catch {
        // Plain text is a leaf.
      }
    } else if (typeof value === "number") {
      counts.set(String(value), (counts.get(String(value)) ?? 0) + 1);
    } else if (typeof value === "object" && value !== null) {
      for (const held of Object.values(value)) visit(held);
    }
  };
  visit([span.attributes, span.events]);

  return counts;
}

/** The texts main removed from a span that the branch still stores. */
function survivorsOfMainDrop(span: OtlpSpan): string[] {
  const sent = leafCounts(span);
  const byMain: OtlpSpan = structuredClone(span);
  mainToolDrop(byMain);
  const byBranch: OtlpSpan = structuredClone(span);
  service.stripSpanContent({ span: byBranch, policy: dropsTools });
  const mainCounts = leafCounts(byMain);
  const branchCounts = leafCounts(byBranch);

  return [...sent.keys()].filter((leaf) => {
    const keptByMain = mainCounts.get(leaf) ?? 0;

    return keptByMain < (sent.get(leaf) ?? 0) && (branchCounts.get(leaf) ?? 0) > keptByMain;
  });
}

describe("OtlpSpanContentDropService against main's tool drop", () => {
  describe("given tool calls set to Dropped", () => {
    describe.each(
      [...TOOL_CALL_FORMATS, ...MAIN_SHAPES, ...OWN_DATA_SPANS]
        .filter(({ name }) => !KEPT_ON_PURPOSE.has(name))
        .map((format) => [format.name, format] as const),
    )("when a span carries %s", (_name, format) => {
      /** @scenario "Nothing main removed for tool calls is stored on the branch" */
      it("stores nothing that main removed", () => {
        expect(survivorsOfMainDrop(spanOf(format))).toEqual([]);
      });
    });

    describe.each([...KEPT_ON_PURPOSE].map((name) => [name] as const))(
      "when a step carries %s",
      (name) => {
        it("keeps what main emptied by its shape alone", () => {
          const format = OWN_DATA_SPANS.find((own) => own.name === name)!;

          expect(survivorsOfMainDrop(spanOf(format))).not.toEqual([]);
        });
      },
    );
  });
});
