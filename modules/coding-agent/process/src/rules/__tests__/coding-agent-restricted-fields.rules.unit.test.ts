/**
 * @vitest-environment node
 * Which session, event and list fields are copies of an attribute, and what a rule leaves of them.
 * @see modules/coding-agent/specs/coding-agent-restricted-attributes.feature
 */
import {
  codingAgentSessionEventSchema,
  codingAgentSessionListRowSchema,
  codingAgentSessionSchema,
} from "@langwatch/coding-agent-contract";
import { codingAgentSessionFixture } from "@langwatch/coding-agent-contract/testing";
import { createAttributeNameMatcher } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  isFieldRestricted,
  withoutRestrictedFields,
} from "../coding-agent-restricted-fields.rules.ts";

/** Ids and names LangWatch gives itself, numbers by position, and records checked by their keys. */
const NOT_FROM_AN_ATTRIBUTE = new Set(
  `
    tenantId projectName sessionKeySource version agent traceIds traceId spanId recordId eventKind
    rateLimitCarrier stepStartedAt gitBranchRepositories usageByContext metricSeries
  `
    .trim()
    .split(/\s+/),
);

/** The fields that can hold text: a count, a time, a cost or a flag cannot repeat an attribute. */
const textFieldsOf = (schema: { shape: Record<string, z.ZodType> }): string[] =>
  Object.entries(schema.shape)
    .filter(([, field]) => !z.union([z.number(), z.boolean()]).validate(plainValueOf(field)))
    .map(([name]) => name);

function plainValueOf(field: z.ZodType): unknown {
  return [0, true].find((value) => field.validate(value)) ?? "text";
}

describe("given the fields a session read answers", () => {
  /** @scenario "Every session and event field is known by the attribute it is copied from" */
  it("knows each text field as a copy, or as not from an attribute", () => {
    const fields = new Set(
      [
        codingAgentSessionSchema,
        codingAgentSessionEventSchema,
        codingAgentSessionListRowSchema,
      ].flatMap(textFieldsOf),
    );
    const unlisted = [...fields].filter(
      (field) => !isFieldRestricted({ field, isRestricted: () => true }),
    );

    expect(unlisted.filter((field) => !NOT_FROM_AN_ATTRIBUTE.has(field))).toEqual([]);
    expect([...NOT_FROM_AN_ATTRIBUTE].filter((field) => !unlisted.includes(field))).toEqual([]);
  });
});

describe("given a session under a rule on its branch", () => {
  const session = codingAgentSessionFixture({
    gitBranch: "feat/a",
    gitBranches: ["feat/a", "feat/b"],
    gitBranchRepositories: [
      {
        repositoryHost: "github.com",
        repositoryOwner: "acme",
        repositoryName: "shop",
        branch: "feat/a",
      },
    ],
    pullRequests: 2,
    toolCounts: { Read: 3 },
  });

  /** @scenario "A session leaves out the fields copied from a restricted attribute" */
  it("empties the branch wherever the row holds it, and keeps counts and other fields", () => {
    const read = withoutRestrictedFields({
      row: session,
      isRestricted: (attribute) => attribute === "vcs.ref.head.name",
    });

    expect(read).toEqual({
      ...session,
      gitBranch: "",
      gitBranches: [],
      gitBranchRepositories: [{ ...session.gitBranchRepositories[0], branch: "" }],
    });
  });

  /** @scenario "A session leaves out the fields copied from a restricted attribute" */
  it("empties counts kept by name with the names", () => {
    const { toolCounts } = withoutRestrictedFields({
      row: session,
      isRestricted: (attribute) => attribute === "tool_name",
    });

    expect(toolCounts).toEqual({});
  });

  /** @scenario "A session leaves out the fields copied from a restricted attribute" */
  it.each(["tool_name", "tool.name", "gen_ai.tool.name"])(
    "empties the MCP servers and tools read from the tool's name, under a rule on %s",
    (rule) => {
      const mcp = { mcpServers: ["orders"], mcpTools: ["find_order"] };
      const read = (hidden: string) =>
        withoutRestrictedFields({
          row: codingAgentSessionFixture(mcp),
          isRestricted: (attribute) => attribute === hidden,
        });

      expect(read(rule)).toMatchObject({ mcpServers: [], mcpTools: [] });
      expect(read("acme.plan")).toMatchObject(mcp);
    },
  );

  /** @scenario "A session leaves out the fields copied from a restricted attribute" */
  it.each([
    { rule: "file_path", left: { filesTouched: [], truncated: true } },
    { rule: "gen_ai.tool.call.arguments", left: { filesTouched: [], truncated: true } },
    { rule: "gen_ai.tool.call.arguments.path", left: { filesTouched: [], truncated: true } },
    { rule: "stop_reason", left: { filesTouched: ["a.ts"], truncated: false } },
  ])("empties what is read out of $rule", ({ rule, left }) => {
    const row = codingAgentSessionFixture({ filesTouched: ["a.ts"], truncated: true });
    const isRestricted = createAttributeNameMatcher([rule]);

    expect(withoutRestrictedFields({ row, isRestricted })).toMatchObject(left);
  });
});
