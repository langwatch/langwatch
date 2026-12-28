/**
 * @vitest-environment node
 * @see modules/evaluator/specs/evaluator-models.feature
 */
import { describe, expect, it } from "vitest";

import { evaluatorModelsOf } from "../index.ts";

describe("evaluatorModelsOf", () => {
  /** @scenario "An evaluator that embeds text names its embeddings model too" */
  it("names the judge model and the embeddings model, each once", () => {
    const models = evaluatorModelsOf({
      type: "evaluator",
      config: {
        evaluatorType: "ragas/response_relevancy",
        settings: {
          model: "openai/gpt-6-luna",
          embeddings_model: "openai/text-embedding-3-small",
        },
      },
    });

    expect(models).toEqual(["openai/gpt-6-luna", "openai/text-embedding-3-small"]);
  });

  /** @scenario "A code or workflow evaluator names no model" */
  it("names no model for a workflow evaluator", () => {
    expect(evaluatorModelsOf({ type: "workflow", config: { model: "openai/gpt-6-luna" } })).toEqual(
      [],
    );
  });
});
