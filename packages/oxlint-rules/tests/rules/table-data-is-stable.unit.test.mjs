import { afterAll, describe, expect, it } from "vitest";

import { tableDataIsStableRule } from "../../src/rules/table-data-is-stable.rule.mjs";
import { createFixtureWorkspace, runRule } from "../../src/testing.mjs";

const workspace = createFixtureWorkspace({
  features: { agent: { layoutVersion: 0, roles: { browser: {} } } },
});

afterAll(() => workspace.cleanup());

const FILE = "modules/agent/browser/src/ui/sections/agent-table.tsx";

function reportCode(code) {
  return runRule(tableDataIsStableRule, { code, cwd: workspace.cwd, filename: FILE }).map(
    ({ messageId }) => messageId,
  );
}

function report({ before = "", data, above = "" }) {
  return reportCode(
    `${above}\nfunction AgentTable({ rows, run }) {\n${before}\nreturn useReactTable({ ${data}, columns });\n}`,
  );
}

function reportOptions(before) {
  return reportCode(
    `function AgentTable({ rows }) {\n${before}\nreturn useReactTable(options);\n}`,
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

  describe("when its data reaches the table through local names", () => {
    /** @scenario "Table data built in render is reported" */
    it("follows an alias, a fallback's name and a named options object", () => {
      const filtered = "const filtered = rows.filter(Boolean);";

      expect(report({ before: `${filtered} const data = filtered;`, data: "data" })).toEqual([
        "dataBuiltInRender",
      ]);
      expect(
        report({ before: `${filtered} const held = run ? filtered : rows;`, data: "data: held" }),
      ).toEqual(["dataBuiltInRender"]);
      expect(reportOptions("const options = { data: rows.filter(Boolean), columns };")).toEqual([
        "dataBuiltInRender",
      ]);
    });
  });

  describe("when its data refers to its own name", () => {
    it("ends, and still reports an array in another branch", () => {
      const held = { before: "let held = run ? rows : held;", data: "data: held" };
      const fallback = { before: "let held = held ? held : run ?? [];", data: "data: held" };

      expect(report(held)).toEqual([]);
      expect(report(fallback)).toEqual(["dataBuiltInRender"]);
    });
  });

  describe("when its data falls back to a default value", () => {
    /** @scenario "Table data built in render is reported" */
    it("reports an empty array default of a prop, a parameter or a pattern", () => {
      const table = "return useReactTable({ data: rows, columns });";
      const components = [
        `function T({ rows = [] }) { ${table} }`,
        `function T(rows = []) { ${table} }`,
        `const T = ({ run: { rows = [] } }) => { ${table} };`,
        `function T({ run }) { const { rows = [] } = run; ${table} }`,
        `function T({ run }) { const { held: rows = run.rows.filter(Boolean) } = run; ${table} }`,
      ];
      for (const code of components) expect(reportCode(code)).toEqual(["dataBuiltInRender"]);
    });

    it("leaves a module constant default and another prop's default alone", () => {
      const table = "return useReactTable({ data: rows, columns });";

      expect(reportCode(`const NO_ROWS = []; function T({ rows = NO_ROWS }) { ${table} }`)).toEqual(
        [],
      );
      expect(reportCode(`function T({ rows, tags = [] }) { ${table} }`)).toEqual([]);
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
      expect(report({ before: "const held = rows; const data = held;", data: "data" })).toEqual([]);
      expect(reportOptions("const options = { data: rows, columns };")).toEqual([]);
      expect(reportOptions("const options = useTableOptions({ rows });")).toEqual([]);
    });

    it("ends on names that only refer to each other", () => {
      expect(report({ before: "let a = b; let b = a;", data: "data: a" })).toEqual([]);
    });
  });
});
