/**
 * Every gate a view column names is one the visibility policy can grant.
 * @see ../lwql-gate.rules.ts
 */
import type { LangWatchQLProtections } from "@langwatch/analytics-contract";
import { ALL_PERMISSIONS } from "@langwatch/authorization";
import { describe, expect, it } from "vitest";

import { LWQL_APP_FUNCTION_CATALOG } from "../../features/app-functions/rules/langwatch-ql-app-function-catalog.rules.ts";
import { EVERY_CATALOGUE_PERMISSION } from "../../services/__tests__/lwql-catalogue-access.fixture.ts";
import { LangWatchQLCatalogShapesService } from "../../services/langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLSchemaService } from "../../services/langwatch-ql-schema.service.ts";
import { gateForContentCategory } from "../lwql-content-gating.rules.ts";
import { heldLwqlGates } from "../lwql-gate.rules.ts";
import { LWQL_VIEW_CATALOG } from "../lwql-view-catalog.rules.ts";

/** Content the data-privacy policy shows, and permissions the authz registry defines. */
const DEFINED_GATES = new Set<string>([
  "input",
  "output",
  "tools",
  "restricted",
  ...ALL_PERMISSIONS,
]);

/** Input and output visible, tool calls hidden: the project restricts only the tools category. */
const TOOLS_ONLY_RESTRICTED: LangWatchQLProtections = {
  catalogue: EVERY_CATALOGUE_PERMISSION,
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  contentCategories: { tools: { canSee: false } },
};

describe("given the shipped view catalogue", () => {
  describe("when each column's gates are read", () => {
    it("names only content gates and registry permissions", () => {
      const undefinedGates = LWQL_VIEW_CATALOG.flatMap((view) =>
        view.columns.flatMap((column) =>
          column.gates
            .filter((gate) => !DEFINED_GATES.has(gate))
            .map((gate) => `${view.name}.${column.name}: ${gate}`),
        ),
      );

      expect(undefinedGates).toEqual([]);
    });

    it("gates cost with the cost:view permission", () => {
      const totalCost = LWQL_VIEW_CATALOG.find((view) => view.name === "traces")?.columns.find(
        (column) => column.name === "TotalCost",
      );

      expect(totalCost?.gates).toEqual(["cost:view"]);
    });
  });
});

describe("given a caller whose project restricts only the tools content category", () => {
  describe("when the gates the caller holds are derived", () => {
    /** @scenario "Tool-call content is gated by the tools category, not by input" */
    it("holds input and output but not tools", () => {
      const held = heldLwqlGates(TOOLS_ONLY_RESTRICTED);

      expect([held.has("input"), held.has("output"), held.has("tools")]).toEqual([
        true,
        true,
        false,
      ]);
    });

    /** @scenario "Tool-call content is gated by the tools category, not by input" */
    it("withholds the tool-result column for lacking tools while keeping captured input", () => {
      const withheld = LangWatchQLCatalogShapesService.create().gatedColumnGates({
        protections: TOOLS_ONLY_RESTRICTED,
        views: LWQL_VIEW_CATALOG.filter((view) =>
          ["coding_tool_results", "spans"].includes(view.name),
        ),
      });

      expect(withheld.OutputText).toEqual(["tools"]);
      expect(withheld.CapturedInput).toBeUndefined();
    });

    /** @scenario "Tool-call content is gated by the tools category, not by input" */
    it("withholds an evaluation's inputs and a simulation's reasoning, as trace reads do", () => {
      const gatesOf = (viewName: string) =>
        LangWatchQLCatalogShapesService.create().gatedColumnGates({
          protections: TOOLS_ONLY_RESTRICTED,
          views: LWQL_VIEW_CATALOG.filter((view) => view.name === viewName),
        });
      const evaluations = gatesOf("evaluations");

      expect([evaluations.CapturedInputs, evaluations.Details]).toEqual([["tools"], ["tools"]]);
      expect(gatesOf("simulations").Reasoning).toEqual(["tools"]);
    });
  });

  describe("when content that mixes tool calls with other content is offered", () => {
    /** @scenario "Tool-call content is gated by the tools category, not by input" */
    it("withholds a mixed-content function and the log attributes until tools are visible", () => {
      const offered = (protections: LangWatchQLProtections) => {
        const functions = LangWatchQLSchemaService.create().describeAppFunctions({ protections });
        const withheld = LangWatchQLCatalogShapesService.create().gatedColumnGates({
          protections,
          views: LWQL_VIEW_CATALOG.filter((view) => view.name === "logs"),
        });
        return {
          thread: functions.find((fn) => fn.name === "llm_readable_thread")?.available,
          attributes: withheld.AttributesJson === undefined,
        };
      };
      const toolsVisible = {
        ...TOOLS_ONLY_RESTRICTED,
        contentCategories: { tools: { canSee: true } },
      };

      expect(offered(TOOLS_ONLY_RESTRICTED)).toEqual({ thread: false, attributes: false });
      expect(offered(toolsVisible)).toEqual({ thread: true, attributes: true });
    });
  });

  describe("when a trace correction's patch is offered", () => {
    const patchGatesFor = (protections: LangWatchQLProtections) =>
      LangWatchQLCatalogShapesService.create().gatedColumnGates({
        protections,
        views: LWQL_VIEW_CATALOG.filter((view) => view.name === "trace_edit_overlays"),
      }).Patch;
    const everythingVisible = {
      ...TOOLS_ONLY_RESTRICTED,
      contentCategories: { tools: { canSee: true } },
    };

    /** @scenario "Tool-call content is gated by the tools category, not by input" */
    it("withholds it from a caller who may not see tool calls, or input", () => {
      expect(patchGatesFor(TOOLS_ONLY_RESTRICTED)).toEqual(["tools"]);
      expect(patchGatesFor({ ...everythingVisible, canSeeCapturedInput: false })).toEqual([
        "input",
      ]);
    });

    /** @scenario "A correction's patch asks for everything it can hold" */
    it("withholds it from a caller with a hidden system prompt or attribute", () => {
      const restricted = { tools: { canSee: true }, restricted: { canSee: false } };

      expect(patchGatesFor({ ...everythingVisible, contentCategories: restricted })).toEqual([
        "restricted",
      ]);
    });

    /** @scenario "A correction's patch asks for everything it can hold" */
    it("withholds it from a caller who may not see costs, naming every gate they lack", () => {
      const costsHidden = { ...everythingVisible, canSeeCosts: false };

      expect(patchGatesFor(costsHidden)).toEqual(["cost:view"]);
      expect(patchGatesFor({ ...TOOLS_ONLY_RESTRICTED, canSeeCosts: false })).toEqual([
        "cost:view",
        "tools",
      ]);
    });

    /** @scenario "A correction's patch asks for everything it can hold" */
    it("offers it to a caller who may see everything", () => {
      const everything = { tools: { canSee: true }, restricted: { canSee: true } };

      expect(patchGatesFor(everythingVisible)).toBeUndefined();
      expect(
        patchGatesFor({ ...everythingVisible, contentCategories: everything }),
      ).toBeUndefined();
    });
  });

  describe("when tool calls are visible to the caller", () => {
    /** @scenario "Tool-call content is gated by the tools category, not by input" */
    it("holds tools", () => {
      const held = heldLwqlGates({
        ...TOOLS_ONLY_RESTRICTED,
        contentCategories: { tools: { canSee: true } },
      });

      expect(held.has("tools")).toBe(true);
    });
  });

  describe("when the protections carry no content categories at all", () => {
    /** @scenario "Tool-call content is gated by the tools category, not by input" */
    it("holds tools, as span reads do", () => {
      const { contentCategories: _absent, ...withoutCategories } = TOOLS_ONLY_RESTRICTED;

      expect(heldLwqlGates(withoutCategories).has("tools")).toBe(true);
    });
  });
});

describe("given every column and function gated on tools", () => {
  /** @scenario "A saved query's background run is not held back by the tools category" */
  it("is gated on input or output too, so hiding those still refuses a background run", () => {
    const gated = [
      ...LWQL_VIEW_CATALOG.flatMap((view) =>
        view.columns.map(({ name, gates }) => ({ name: `${view.name}.${name}`, gates })),
      ),
      ...LWQL_APP_FUNCTION_CATALOG.map(({ name, gates }) => ({ name, gates })),
    ].filter(({ gates }) => gates.includes("tools"));

    expect(gated.length).toBeGreaterThan(0);
    expect(
      gated.filter(({ gates }) => !gates.includes("input") && !gates.includes("output")),
    ).toEqual([]);
  });
});

describe("given the data-privacy tools content category", () => {
  /** @scenario "Tool-call content is gated by the tools category, not by input" */
  it("is governed by the tools gate", () => {
    expect(gateForContentCategory("tools")).toBe("tools");
  });

  /** @scenario "Tool-call content is gated by the tools category, not by input" */
  it("keeps system instructions on the input gate", () => {
    expect(gateForContentCategory("system")).toBe("input");
  });
});
