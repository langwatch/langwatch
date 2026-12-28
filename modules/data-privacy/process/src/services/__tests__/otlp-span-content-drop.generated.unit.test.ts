import {
  CHAT_ARRAY_KEYS,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  stripRolesFromChatArrayJson,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { describe, expect, it } from "vitest";

import { indexedTurnMatcher } from "../../rules/otlp-indexed-turns.rules.ts";
import { OtlpSpanContentDropService } from "../otlp-span-content-drop.service.ts";

/** Spec: modules/data-privacy/specs/span-content-drop.feature */

const SEED = 11415;
const CASES = 600;
/** Text a person or a model wrote outside any tool part; it must stay. */
const KEEP = "keep";
/** Text inside a tool turn, a tool part or a tool call; it may go. */
const TOOL = "tool";
/**
 * Text of a project's own row, which main removes and this keeps: a tool row in a list with no
 * chat turn and no message field, or the tool calls of a row naming no role or type.
 */
const OWN_ROW = "row";
const TOOL_ROLES = new Set(["tool", "function"]);
const ZERO = { low: 0, high: 0 };

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Step = "model" | "tool" | "other";
type Random = { pick: <T>(items: readonly T[]) => T; chance: (p: number) => boolean };

/** A small seeded generator (mulberry32), so a failing case can be found again by its index. */
function randomFrom(seed: number): Random {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  return {
    pick: (items) => items[Math.floor(next() * items.length)]!,
    chance: (p) => next() < p,
  };
}

let counter = 0;
const text = (kind: string) => `${kind}-${++counter}`;

function toolCall(kind = TOOL): Json {
  return { id: text(kind), type: "function", function: { name: "f", arguments: text(kind) } };
}

function part(random: Random, kind: string): Json {
  return random.pick([
    () => ({ type: "text", text: text(kind) }),
    () => ({ type: "tool_use", id: "u", name: "f", input: { q: text(TOOL) } }),
    () => ({ type: "tool_result", tool_use_id: "u", content: text(TOOL) }),
    () => ({ type: "tool-call", toolCallId: "u", toolName: "f", input: { q: text(TOOL) } }),
    () => ({ toolUse: { toolUseId: "u", input: { q: text(TOOL) } } }),
    () => ({ functionCall: { name: "f", args: { q: text(TOOL) } } }),
  ])();
}

/** One turn of a conversation, with every leaf labelled by whether it may go. */
function turn(random: Random): Json {
  const role = random.pick([
    "user",
    "assistant",
    "system",
    "tool",
    "function",
    "human",
    "ai",
    "critic",
    "ipython",
    "",
  ]);
  const isTool = TOOL_ROLES.has(role);
  const kind = isTool ? TOOL : KEEP;
  const message: Record<string, Json> = {};
  const roleField = random.chance(0.15) && role !== "" ? "type" : "role";
  if (role !== "") message[roleField] = role;
  const content = random.pick(["text", "parts", "refusal", "none"]);
  if (content === "text") message.content = text(kind);
  if (content === "parts") {
    message.content = Array.from({ length: 1 + Math.floor(random.chance(0.5) ? 2 : 0) }, () =>
      part(random, kind),
    );
  }
  if (content === "refusal") message.refusal = text(kind);
  if (isTool) message.tool_call_id = "u";
  // Outside a chat list, a row that names no role or type is a project's own: its calls stay.
  if (!isTool && random.chance(0.3)) message.tool_calls = [toolCall(role === "" ? OWN_ROW : TOOL)];
  if (Object.keys(message).every((field) => field === roleField)) message.content = text(kind);

  return message;
}

/** A project's own structured answer that only looks like a tool call. */
function ownAnswer(random: Random): Json {
  return random.pick([
    () => ({ type: "function", name: text(KEEP), body: text(KEEP) }),
    () => ({ type: "tool", name: text(KEEP), price: text(KEEP) }),
    () => [{ type: "function", function: { name: text(KEEP), description: text(KEEP) } }],
  ])();
}

/**
 * An entry that is no chat message beside a user turn: a tool row without a message field (a tool
 * result, since a chat turn stands beside it), a plain text or a number.
 */
function otherEntries(random: Random): Json[] {
  const entry = random.pick([
    () => ({ role: random.pick(["tool", "function"]), name: "f", output: text(TOOL) }),
    () => text(KEEP),
    () => 42,
  ])();
  return [{ role: "user", content: text(KEEP) }, entry];
}

/** A project's own rows with a role field and no message field: no chat turn among them. */
function ownRows(): Json {
  return [
    { role: "tool", name: text(OWN_ROW) },
    { role: "user", name: text(OWN_ROW) },
  ];
}

function conversationValue(random: Random): Json {
  const turns = Array.from({ length: 1 + Math.floor(random.chance(0.6) ? 3 : 1) }, () =>
    turn(random),
  );
  if (random.chance(0.25)) turns.push(...otherEntries(random));
  return random.pick([
    () => turns,
    () => ({ type: "chat_messages", value: turns }),
    () => ({ type: "json", value: turns }),
    () => ({ value: turns }),
    () => turns[0]!,
    () => ownAnswer(random),
    () => ownRows(),
  ])();
}

/** Labels every text leaf as tool text: on a tool step every input and output is the tool's. */
function relabel(value: Json): Json {
  if (typeof value === "string") return value.replace(/^keep-/, `${TOOL}-`);
  if (Array.isArray(value)) return value.map(relabel);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, held]) => [key, relabel(held)]));
  }
  return value;
}

const STEP_TYPES: Record<Step, string> = { model: "llm", tool: "tool", other: "span" };
const MESSAGE_KEYS = ["gen_ai.input.messages", "gen_ai.output.messages"];
const STEP_KEYS = ["input.value", "output.value", "langwatch.input", "langwatch.output"];

function string(key: string, value: string): OtlpSpan["attributes"][number] {
  return { key, value: { stringValue: value } };
}

/** Turns spelled out one attribute at a time, as `<key>.<n>.role` and `<key>.<n>.content`. */
function numbered(random: Random, key: string, step: Step): OtlpSpan["attributes"] {
  return Array.from({ length: 2 }, (_, index) => {
    const role = random.pick(["user", "assistant", "tool", "function", "human"]);
    const kind = TOOL_ROLES.has(role) || step === "tool" ? TOOL : KEEP;
    return [string(`${key}.${index}.role`, role), string(`${key}.${index}.content`, text(kind))];
  }).flat();
}

/** What a message event's content holds: text, a person's JSON, or a list of parts. */
function eventValue(random: Random, key: string): Json | string {
  if (key === "content") {
    return random.pick([
      () => text(KEEP),
      () => ({ type: "function", name: text(KEEP) }),
      () => ({ question: text(KEEP), tool_calls: [text(KEEP)] }),
      () => [part(random, KEEP), part(random, KEEP)],
    ])();
  }
  return random.pick([
    () => ({ role: "assistant", content: text(KEEP), tool_calls: [toolCall()] }),
    () => ({ content: text(KEEP), tool_calls: [toolCall()] }),
    () => ({ question: text(KEEP), tool_calls: [text(KEEP)] }),
    () => ({ type: "function", name: text(KEEP) }),
  ])();
}

function spanFor(random: Random, index: number): OtlpSpan {
  const step = random.pick<Step>(["model", "tool", "other"]);
  const attributes: OtlpSpan["attributes"] = [string("langwatch.span.type", STEP_TYPES[step])];
  const key = random.pick([...MESSAGE_KEYS, ...STEP_KEYS]);
  if (random.chance(0.2)) {
    attributes.push(...numbered(random, key, step));
  } else {
    const value = conversationValue(random);
    const isWholeTool = step === "tool";
    attributes.push(string(key, JSON.stringify(isWholeTool ? relabel(value) : value)));
  }
  const events: OtlpSpan["events"] = [];
  if (random.chance(0.3)) {
    const name = random.pick(["gen_ai.user.message", "gen_ai.assistant.message", "gen_ai.choice"]);
    const eventKey = random.pick(["content", "message", "gen_ai.event.content"]);
    const value = eventValue(random, eventKey);
    const held = step === "tool" ? relabel(value as Json) : value;
    events.push({
      name,
      timeUnixNano: ZERO,
      attributes: [string(eventKey, typeof held === "string" ? held : JSON.stringify(held))],
      droppedAttributesCount: 0,
    });
  }

  return {
    traceId: "0".repeat(32),
    spanId: index.toString(16).padStart(16, "0"),
    name: `step ${index}`,
    kind: 1,
    startTimeUnixNano: ZERO,
    endTimeUnixNano: ZERO,
    attributes,
    events,
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

/** Main's tool removal: tool and function turns and tool calls, on every chat key and turn. */
function mainRoleDrop(span: OtlpSpan): void {
  const pass = (attributes: OtlpSpan["attributes"]) => {
    const inTurn = indexedTurnMatcher({ attributes, roles: TOOL_ROLES, stripToolCalls: true });
    return attributes
      .filter(({ key }) => !inTurn(key))
      .map((attr) => {
        const json = attr.value?.stringValue;
        if (!CHAT_ARRAY_KEYS.has(attr.key) || typeof json !== "string") return attr;
        const result = stripRolesFromChatArrayJson(json, TOOL_ROLES, true);
        return result.kind === "stripped" ? { ...attr, value: { stringValue: result.json } } : attr;
      });
  };
  span.attributes = pass(span.attributes);
}

function leavesOf(span: OtlpSpan): string[] {
  const leaves: string[] = [];
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      leaves.push(value);
      try {
        const parsed: unknown = JSON.parse(value);
        if (typeof parsed === "object" && parsed !== null) visit(parsed);
      } catch {
        // Plain text is a leaf.
      }
    } else if (typeof value === "object" && value !== null) {
      for (const held of Object.values(value)) visit(held);
    }
  };
  visit([span.attributes, span.events]);
  return leaves.filter((leaf) => /^(keep|tool|row)-\d+$/.test(leaf));
}

function jsonKindOf(value: unknown): string {
  if (value === null) return "null";
  return Array.isArray(value) ? "list" : typeof value;
}

/** The JSON kind of each stored value that arrived as a JSON object or list. */
function rootsOf(span: OtlpSpan): Map<string, string> {
  const roots = new Map<string, string>();
  const read = (where: string, attributes: OtlpSpan["attributes"]) => {
    for (const { key, value } of attributes) {
      try {
        const parsed: unknown = JSON.parse(value?.stringValue ?? "");
        roots.set(`${where}${key}`, jsonKindOf(parsed));
      } catch {
        // Not JSON.
      }
    }
  };
  read("", span.attributes);
  span.events.forEach((event, index) => read(`event ${index} `, event.attributes));
  return roots;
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

type Finding = { index: number; rule: string; detail: string; span: string };

function findingsOf(index: number, span: OtlpSpan): Finding[] {
  const byMain = structuredClone(span);
  mainRoleDrop(byMain);
  const byBranch = structuredClone(span);
  service.stripSpanContent({ span: byBranch, policy: dropsTools });
  const sent = leavesOf(span);
  const keptByMain = new Set(leavesOf(byMain));
  const kept = new Set(leavesOf(byBranch));
  const shown = JSON.stringify([span.attributes, span.events.map((event) => event.attributes)]);
  const found: Finding[] = [];
  const add = (rule: string, detail: string) => found.push({ index, rule, detail, span: shown });

  for (const leaf of sent) {
    const isOwnRow = leaf.startsWith(`${OWN_ROW}-`);
    if (!isOwnRow && !keptByMain.has(leaf) && kept.has(leaf)) add("main removes it", leaf);
    if (leaf.startsWith(`${KEEP}-`) && !kept.has(leaf)) add("text is lost", leaf);
  }
  const after = rootsOf(byBranch);
  for (const [where, kind] of rootsOf(span)) {
    if (after.has(where) && after.get(where) !== kind) {
      add("root is emptied", `${where}: ${kind} -> ${after.get(where)}`);
    }
  }
  return found;
}

describe("OtlpSpanContentDropService over generated conversations", () => {
  describe("given tool calls set to Dropped", () => {
    describe(`when ${CASES} conversations are generated from seed ${SEED}`, () => {
      const random = randomFrom(SEED);
      const findings = Array.from({ length: CASES }, (_, index) =>
        findingsOf(index, spanFor(random, index)),
      ).flat();
      const firstOf = (rule: string) => findings.filter((f) => f.rule === rule).slice(0, 3);

      /** @scenario "Generated conversations lose what main removed and keep their root and text" */
      it("stores no tool or function turn that main removes", () => {
        expect(firstOf("main removes it")).toEqual([]);
      });

      /** @scenario "Generated conversations lose what main removed and keep their root and text" */
      it("never removes the root of a value or turns it into another kind", () => {
        expect(firstOf("root is emptied")).toEqual([]);
      });

      /** @scenario "Generated conversations lose what main removed and keep their root and text" */
      it("loses no text outside a tool part", () => {
        expect(firstOf("text is lost")).toEqual([]);
      });
    });
  });
});
