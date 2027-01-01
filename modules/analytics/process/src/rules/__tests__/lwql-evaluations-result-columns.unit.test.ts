/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluation-result-columns.feature
 */
import { describe, expect, it } from "vitest";

import { LangWatchQLCatalogShapesService } from "../../services/langwatch-ql-catalog-shapes.service.ts";
import { pickLwqlViewByName } from "../lwql-view-catalog.rules.ts";

const RESULT_COLUMNS = ["Origin", "Engine", "JudgedOn", "Reason", "ConversationId", "CostUsd"];

describe("given the LangWatchQL evaluations view", () => {
  /** @scenario The LangWatchQL evaluations view exposes the result columns */
  it("exposes each result column, Reason behind output content and CostUsd behind cost:view", () => {
    const view = pickLwqlViewByName("evaluations");
    if (!view) throw new Error("no evaluations view");
    const shapes = LangWatchQLCatalogShapesService.create();
    const gatesOf = (name: string) => {
      const column = view.columns.find((candidate) => candidate.name === name);
      if (!column) throw new Error(`evaluations has no ${name} column`);
      return [...shapes.columnGates({ view, column })];
    };

    expect(RESULT_COLUMNS.map((name) => [name, gatesOf(name)])).toEqual([
      ["Origin", []],
      ["Engine", []],
      ["JudgedOn", []],
      ["Reason", ["output"]],
      ["ConversationId", []],
      ["CostUsd", ["cost:view"]],
    ]);
  });

  /** @scenario The Origin column is described by the origins a stored run has */
  it("describes Origin without audit, which no stored run has", () => {
    const description = pickLwqlViewByName("evaluations")?.columns.find(
      ({ name }) => name === "Origin",
    )?.description;

    for (const origin of ["online", "backfill", "evaluate"]) expect(description).toContain(origin);
    expect(description).not.toContain("audit");
  });
});
