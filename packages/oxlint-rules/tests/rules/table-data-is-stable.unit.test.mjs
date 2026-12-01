import { afterAll, describe, expect, it } from "vitest";

import { tableDataIsStableRule } from "../../src/rules/table-data-is-stable.rule.mjs";
import { createFixtureWorkspace, runRule } from "../../src/testing.mjs";

const workspace = createFixtureWorkspace({
  features: { agent: { layoutVersion: 0, roles: { browser: {} } } },
});

afterAll(() => workspace.cleanup());

const FILE = "modules/agent/browser/src/ui/sections/agent-table.tsx";

function report({ before = "", data, above = "" }) {
  const code = `${above}\nfunction AgentTable({ rows, run }) {\n${before}\nreturn useReactTable({ ${data}, columns });\n}`;

  return runRule(tableDataIsStableRule, { code, cwd: workspace.cwd, filename: FILE }).map(
    ({ messageId }) => messageId,
  );
}

describe("given a component that calls useReactTable", () => {
  describe("when its data is built in render", () => {
    /** @scenario "Table data built in render is reported" */
    it("reports a call, a literal and a fallback literal, inline or named", () => {
      const built = [
        "rowsInRun(rows)",
        "run ? rowsInRun(run.rows) : []",
        "run?.rows ?? []",
        "rows.filter((row) => row.ready)",
        "(rows ?? [])",
      ];
      for (const expression of built) {
        expect(report({ data: `data: ${expression}` })).toEqual(["dataBuiltInRender"]);
        expect(report({ before: `const data = ${expression};`, data: "data" })).toEqual([
          "dataBuiltInRender",
        ]);
      }
    });
  });

  describe("when its data keeps its identity between renders", () => {
    /** @scenario "Table data that keeps its identity is left alone" */
    it("reports nothing for a prop, a hook's value or a module constant", () => {
      expect(report({ data: "data: rows" })).toEqual([]);
      expect(report({ data: "data: run.rows" })).toEqual([]);
      expect(
        report({
          before: "const held = useMemo(() => rowsInRun(rows), [rows]);",
          data: "data: held",
        }),
      ).toEqual([]);
      expect(
        report({ before: "const held = React.useMemo(() => [], []);", data: "data: held" }),
      ).toEqual([]);
      expect(report({ above: "const NO_ROWS = [];", data: "data: rows ?? NO_ROWS" })).toEqual([]);
      expect(report({ above: "const NO_ROWS = [];", data: "data: NO_ROWS" })).toEqual([]);
    });
  });
});
