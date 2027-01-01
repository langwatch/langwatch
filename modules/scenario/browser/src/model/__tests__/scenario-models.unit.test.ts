import { describe, expect, it } from "vitest";

import { scenarioModelsOf } from "../scenario-models.ts";

describe("given the models a scenario may override", () => {
  /** @scenario "The scenarios list says it for the models a scenario overrides" */
  it("names the ones it overrides, and none when it uses the project's own", () => {
    const judgeModel = "openai/gpt-5.4-nano";

    expect(scenarioModelsOf({ simulatorModel: null, judgeModel })).toEqual([judgeModel]);
    expect(scenarioModelsOf({ simulatorModel: null, judgeModel: null })).toEqual([]);
  });
});
