/**
 * Which provider row an embedding call may report as its own.
 * Spec: modules/topic/specs/topic-window-clustering.feature
 */
import { describe, expect, it } from "vitest";

import { rowNamesModel } from "../execution-handle.rules.ts";

type Row = Parameters<typeof rowNamesModel>[0]["row"];

const row = (overrides: Partial<Row> = {}): Row => ({
  models: null,
  embeddingsModels: null,
  customModels: [],
  customEmbeddingsModels: [],
  ...overrides,
});

describe("rowNamesModel", () => {
  /** @scenario "Embedding spend names the provider row only when that row lists the model" */
  it("names a row only when it lists the model, so another row serving it is not misreported", () => {
    expect(rowNamesModel({ row: row(), model: "openai/my-embedder" })).toBe(false);
    expect(
      rowNamesModel({
        row: row({ customEmbeddingsModels: [{ modelId: "my-embedder" }] }),
        model: "openai/my-embedder",
      }),
    ).toBe(true);
    expect(
      rowNamesModel({
        row: row({ embeddingsModels: ["text-embedding-3-small"] }),
        model: "openai/text-embedding-3-small",
      }),
    ).toBe(true);
  });
});
