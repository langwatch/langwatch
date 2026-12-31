/**
 * The fields of a trace that are copied out of one attribute, under a rule on that attribute.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import {
  CONTENT_KEY_CATALOG,
  PRIVACY_DROPPED_MARKER_ATTR,
  PRIVACY_PII_INCOMPLETE_MARKER_ATTR,
  stripRolesFromChatArrayJson,
} from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import {
  redactV2Content,
  type TraceContentPrivacy,
  withoutRestrictedCopies,
} from "../trace-read-mappers.rules.ts";
import { gateTreeNodes } from "../trace-view-gates.rules.ts";

const contentPrivacy: TraceContentPrivacy = {
  contentKeyCatalog: CONTENT_KEY_CATALOG,
  droppedMarkerAttribute: PRIVACY_DROPPED_MARKER_ATTR,
  piiIncompleteMarkerAttribute: PRIVACY_PII_INCOMPLETE_MARKER_ATTR,
  stripRolesFromChatArrayJson,
  getResolvedPolicyForProject: () => {
    throw new Error("the resolved data-privacy policy is not read by these cases");
  },
};

const header = {
  traceId: "trace-1",
  conversationId: "conversation-1",
  userId: "user-1",
  serviceName: "checkout",
  models: ["model-1"],
  attributes: { "langwatch.user_id": "user-1" },
};
const readHiding = (...patterns: string[]) =>
  redactV2Content(
    header,
    {
      canSeeCapturedInput: true,
      canSeeCapturedOutput: true,
      hiddenAttributes: patterns.map((pattern) => ({ pattern, visibleTo: "Admins" })),
    },
    contentPrivacy,
  );

describe("given a rule on the attribute a trace's own field is copied from", () => {
  /** @scenario "A trace leaves out a field copied from a restricted attribute" */
  it("leaves the field out for a viewer outside the audience, and keeps the others", () => {
    expect(readHiding("langwatch.user_id")).toMatchObject({
      userId: null,
      conversationId: "conversation-1",
      serviceName: "checkout",
      models: ["model-1"],
    });
    expect(readHiding("gen_ai.conversation.id", "service.*", "metadata.model")).toMatchObject({
      userId: "user-1",
      conversationId: null,
      serviceName: "",
      models: [],
    });
  });

  /** @scenario "A trace leaves out a field copied from a restricted attribute" */
  it("shows every field to a viewer with nothing hidden", () => {
    expect(readHiding()).toMatchObject(header);
  });
});

describe("given a rule on the attribute a row, a step or a nested value is copied from", () => {
  const hiding = (...patterns: string[]) => ({
    canSeeCosts: true,
    hiddenAttributes: patterns.map((pattern) => ({ pattern, visibleTo: "Admins" })),
  });

  /** @scenario "A trace leaves out a field copied from a restricted attribute" */
  it("leaves out a row's origin, prompt and models", () => {
    const row = {
      origin: "simulation",
      selectedPromptId: "prompt-1",
      primaryModel: "model-1",
      scenarioRunId: "run-1",
    };

    expect(
      withoutRestrictedCopies({
        row,
        protections: hiding("langwatch.origin", "langwatch.prompt.*", "metadata.model"),
      }),
    ).toEqual({
      origin: "",
      selectedPromptId: null,
      primaryModel: "",
      scenarioRunId: "run-1",
    });
  });

  /** @scenario "A trace leaves out a field copied from a restricted attribute" */
  it("leaves out a list row's labels, prompt and prompt version", () => {
    const row = { labels: ["beta"], promptId: "prompt-1", promptVersionNumber: 3 };
    const read = (...patterns: string[]) =>
      withoutRestrictedCopies({ row, protections: hiding(...patterns) });

    expect(read("langwatch.labels", "langwatch.prompt.version.number")).toEqual({
      labels: [],
      promptId: "prompt-1",
      promptVersionNumber: null,
    });
    expect(read("langwatch.prompt.id")).toEqual({
      labels: ["beta"],
      promptId: null,
      promptVersionNumber: null,
    });
  });

  /** @scenario "A trace leaves out a field copied from a restricted attribute" */
  it("leaves out the model and type of each step of the tree", () => {
    const nodes = [{ spanId: "span-1", model: "model-1", type: "llm", cost: 1 }] as Parameters<
      typeof gateTreeNodes
    >[0]["nodes"];

    expect(
      gateTreeNodes({ nodes, protections: hiding("metadata.model", "langwatch.span.type") }),
    ).toEqual([{ spanId: "span-1", model: null, type: "span", cost: 1 }]);
    expect(gateTreeNodes({ nodes, protections: hiding() })).toEqual(nodes);
  });

  /** @scenario "A trace leaves out a field copied from a restricted attribute" */
  it("leaves out a step's vendor, tool and agent, each by its own rule", () => {
    const row = { vendor: "acme-ai", toolName: "lookup", agentName: "planner" };
    const read = (pattern: string) =>
      withoutRestrictedCopies({ row, protections: hiding(pattern) });

    expect(read("gen_ai.provider.name")).toEqual({ ...row, vendor: null });
    expect(read("gen_ai.system")).toEqual({ ...row, vendor: null });
    expect(read("gen_ai.tool.name")).toEqual({ ...row, toolName: null });
    expect(read("gen_ai.agent.name")).toEqual({ ...row, agentName: null });
    expect(read("acme.*")).toEqual(row);
  });

  /** @scenario "A tracked event's name is hidden by a rule on its type" */
  it("hides the name of an opened span's event that is named by its type", () => {
    const read = redactV2Content(
      {
        attributes: {},
        events: [
          { name: "refund_asked", attributes: { "event.type": "refund_asked" } },
          { name: "exception", attributes: { "exception.type": "Error" } },
        ],
      },
      { canSeeCapturedInput: true, canSeeCapturedOutput: true, ...hiding("event.type") },
      contentPrivacy,
    );

    expect(read.events.map(({ name }) => name)).toEqual([
      "[REDACTED] (visible to Admins)",
      "exception",
    ]);
  });

  /** @scenario "Evaluation span events withhold their content from a viewer who cannot see tool calls" */
  it("withholds an evaluation event's content when a rule hides its name too", () => {
    const visible = { canSee: true, restrictVisibleTo: null };
    const read = redactV2Content(
      {
        attributes: {},
        events: [
          {
            name: "gen_ai.evaluation.result",
            attributes: {
              "event.type": "gen_ai.evaluation.result",
              "gen_ai.evaluation.explanation": "The balance is 9120 euros.",
            },
          },
        ],
      },
      {
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
        contentCategories: {
          input: visible,
          output: visible,
          system: visible,
          tools: { canSee: false, restrictVisibleTo: "Admins" },
        },
        ...hiding("event.type"),
      },
      contentPrivacy,
    );

    expect(read.events[0]?.name).toBe("[REDACTED] (visible to Admins)");
    expect(JSON.stringify(read)).not.toContain("9120");
  });

  /** @scenario "A key inside a JSON attribute is hidden by a rule on that key" */
  it("hides a key inside an attribute whose text is JSON", () => {
    const text = '\n\t{"age":42,"city":"Utrecht"}';
    const read = redactV2Content(
      { attributes: { profile: text, note: "age 42" } },
      { canSeeCapturedInput: true, canSeeCapturedOutput: true, ...hiding("profile.age") },
      contentPrivacy,
    );

    expect(JSON.parse(String(read.attributes.profile))).toEqual({
      age: "[REDACTED] (visible to Admins)",
      city: "Utrecht",
    });
    expect(read.attributes.note).toBe("age 42");
  });
});
