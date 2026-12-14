/**
 * The run parameters an authored agent declares in its config.
 * @vitest-environment node
 * @see specs/scenarios/scenario-run-parameters.feature
 */
import { describe, expect, it } from "vitest";

import {
  MAX_AGENT_RUN_PARAMETERS,
  connectedAgentConfigSchema,
  connectorAgentConfigSchema,
  httpAgentConfigSchema,
} from "../index.ts";

const call = { language: "python", code: "def execute(input):\n    return {'reply': 'hi'}\n" };

const world = {
  name: "world",
  description: "Which project state the run starts from",
  defaultValue: "no-recent-traces",
  options: ["no-recent-traces", "busy-project"],
};

function httpDeclaring(runParameters: unknown) {
  return httpAgentConfigSchema.safeParse({ url: "https://agent.test", runParameters });
}

describe("given an HTTP agent config declaring world", () => {
  it("keeps the declaration with its options and its default", () => {
    expect(httpDeclaring([world]).data?.runParameters).toEqual([world]);
  });
});

describe("given a Scenario Connector config", () => {
  it("drops runParameters, since a connector's inputs come from its blocks' code", () => {
    const parsed = connectorAgentConfigSchema.parse({ call, runParameters: [world] });

    expect(parsed).not.toHaveProperty("runParameters");
  });
});

describe("given a declaration marked secret", () => {
  /** @scenario "An agent's config cannot declare a secret parameter" */
  it("is refused", () => {
    const parsed = httpDeclaring([{ name: "api_token", secret: true }]);

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(["runParameters", 0]);
  });
});

describe("given more declarations than the limit", () => {
  /** @scenario "An agent's config declares at most twenty parameters" */
  it("is refused", () => {
    const many = Array.from({ length: MAX_AGENT_RUN_PARAMETERS + 1 }, (_, index) => ({
      name: `p_${index}`,
    }));

    expect(MAX_AGENT_RUN_PARAMETERS).toBe(20);
    expect(httpDeclaring(many).success).toBe(false);
    expect(httpDeclaring(many.slice(0, MAX_AGENT_RUN_PARAMETERS)).success).toBe(true);
  });
});

describe("given two declarations of one name", () => {
  /** @scenario "An agent's config cannot declare one name twice" */
  it("is refused on the second", () => {
    const parsed = httpDeclaring([world, { name: "world" }]);

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(["runParameters", 1, "name"]);
  });
});

describe("given a default that is not one of its options", () => {
  /** @scenario "An agent's config cannot default a parameter outside its options" */
  it("is refused on the default", () => {
    const parsed = httpDeclaring([{ ...world, defaultValue: "empty-project" }]);

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(["runParameters", 0, "defaultValue"]);
  });
});

describe("given a name outside the grammar", () => {
  /** @scenario "An agent's config refuses a parameter name outside the grammar" */
  it("is refused", () => {
    expect(httpDeclaring([{ name: "my-world" }]).success).toBe(false);
  });
});

describe("given a connected agent config", () => {
  it("drops runParameters, since a connected agent declares in code", () => {
    const parsed = connectedAgentConfigSchema.parse({
      parameters: [],
      runParameters: [world],
      sdk: { name: "langwatch", version: "1", language: "python" },
    });

    expect(parsed).not.toHaveProperty("runParameters");
  });
});
