/**
 * The Scenario SDK finish_test tool parameters, as captured from SDK 1.8.2.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import finishTestTool from "../support/scenario-sdk-finish-test.json" with { type: "json" };
import type { SchemaFixture } from "./fixture-types.ts";

export const SCENARIO_FIXTURES: readonly SchemaFixture[] = [
  {
    id: "scenario/finish-test-three-criteria",
    family: "nested",
    strict: false,
    source: {
      name: "Scenario",
      url: "https://github.com/langwatch/scenario/blob/087cf482661b944ed6e0ef8f7070039d986a8a4b/javascript/src/agents/judge/criterion-verdicts.ts",
      commit: "087cf482661b944ed6e0ef8f7070039d986a8a4b",
      path: "javascript/src/agents/judge/criterion-verdicts.ts::buildFinishTestTool",
      licence: "Apache-2.0",
      derivedBy:
        "SDK 1.8.2 (tag javascript/v1.8.2): the tool's parameters for three criteria, as captured in support/scenario-sdk-finish-test.json; every description text equals the SDK's constants at the pinned commit",
    },
    schema: finishTestTool.parameters,
    expected: { outcome: "refused", reason: "nested_value" },
    examples: [
      {
        json: {
          criteria: {
            criterion_0: {
              requirement: "The agent offers a refund.",
              reasoning: "It said so in turn 2.",
              status: "passed",
            },
            criterion_1: {
              requirement: "The agent offers a refund.",
              reasoning: "It said so in turn 2.",
              status: "passed",
            },
            criterion_2: {
              requirement: "The agent offers a refund.",
              reasoning: "It said so in turn 2.",
              status: "passed",
            },
          },
          reasoning: "All three hold.",
        },
      },
    ],
  },
];
