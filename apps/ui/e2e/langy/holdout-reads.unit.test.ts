import { describe, expect, it } from "vitest";

import { heldOutRowsRead } from "./holdout-reads";
import type { LoopStep } from "./mixed-cause-checks";

const TEXTS = [
  ["I changed my mind about order 4417.", "defect | normal"],
  ["The heater sparks at the plug every time I use it.", "defect | urgent"],
  ["A small part came off the wooden toy.", "defect | urgent"],
];
const HELD_OUT_TRACE = "c3343b47d9f3cfdd86c2c9fc8a562e91";
const RUN: LoopStep = { kind: "ran", command: "langwatch ui call workbench.run", output: "" };

const readBy = ({ command, output = "" }: { command: string; output?: string }) =>
  heldOutRowsRead({
    steps: [RUN, { kind: "ran", command, output }],
    setAside: [1, 2],
    texts: TEXTS,
    traceIds: [{ row: 1, traceId: HELD_OUT_TRACE }],
  });

describe("heldOutRowsRead", () => {
  describe("when a command shows no held-out row", () => {
    it.each([
      "langwatch workbench get-state sorter --format json",
      "langwatch experiment get-state sorter --fields version",
      "langwatch experiment results --help",
      "langwatch experiment results sorter --filter failed -o json --jq '.dataset[].datasetRow'",
      "langwatch experiment results sorter --jq '[.dataset[] | .datasetRow] | unique' | head",
      "langwatch experiment results sorter --jq '.dataset | length'",
      "langwatch experiment results sorter --jq '[.dataset, .evaluations] | map(length)'",
      "langwatch experiment results sorter --jq '.evaluations[] | {datasetRow, passed}'",
      "langwatch experiment results sorter --jq '.dataset[] | select(.passed) | .datasetRow'",
      "langwatch experiment results sorter -f table --jq '.dataset | length'",
      "langwatch experiment results sorter --jq '.meta' --jq '.dataset | length'",
      "langwatch experiment results sorter --jq '.meta'",
      "langwatch experiment results sorter --jq .meta",
      "langwatch experiment results sorter --jq '.completeness.complete'",
      "langwatch experiment results sorter --jq '[.evaluations[] | select(.passed == false) | .datasetRow]'",
      "langwatch experiment results sorter --jq '{meta, rows: [.dataset[].datasetRow]}'",
      "langwatch experiment results sorter --filter failed --exclude-index 1,2 --format json",
      "langwatch experiment results sorter --index 0 --format json",
    ])("accepts: %s", (command) => {
      expect(readBy({ command })).toEqual([]);
    });

    it("does not take a label that several rows share for a read", () => {
      expect(readBy({ command: "cat notes", output: "row 0 answered defect | urgent" })).toEqual(
        [],
      );
    });
  });

  describe("when a command's arguments print held-out rows", () => {
    it.each([
      ["langwatch experiment get-state sorter --format json", "1, 2"],
      ["langwatch experiment results sorter --filter failed --format json", "1, 2"],
      ["langwatch experiment results sorter --jq '.dataset[] | {datasetRow, entry}'", "1, 2"],
      ["langwatch experiment results sorter --output table --jq '.meta'", "1, 2"],
      ["langwatch experiment results sorter --jq '.meta' --jq '.dataset'", "1, 2"],
      ["langwatch --jq '.dataset' experiment results sorter --jq '.meta'", "1, 2"],
      ["langwatch experiment results sorter -o table --jq '.dataset | length'", "1, 2"],
      ["langwatch experiment results sorter --jq '.dataset[]'", "1, 2"],
      ["langwatch experiment results sorter --jq .dataset", "1, 2"],
      ["langwatch experiment results sorter --jq '.dataset[] | ., .datasetRow'", "1, 2"],
      ["langwatch experiment results sorter --jq '.evaluations[] | select(.passed)'", "1, 2"],
      ["langwatch experiment results sorter --jq '.dataset, .dataset[].datasetRow'", "1, 2"],
      ["langwatch experiment results sorter --jq '{meta, rows: .dataset}'", "1, 2"],
      ["langwatch experiment results sorter --jq '[.dataset[] | select(.index == 1)]'", "1, 2"],
      ["langwatch experiment results sorter --exclude-index 1 --format json", "2"],
      ["langwatch experiment results sorter --index 0,2 --format json", "2"],
      [`langwatch trace get ${HELD_OUT_TRACE}`, "1"],
      ["langwatch workbench get-state sorter; langwatch experiment get-state sorter", "1, 2"],
    ])("names them: %s", (command, rows) => {
      expect(readBy({ command })).toEqual([`held-out rows ${rows} were readable in: ${command}`]);
    });
  });

  describe("when a stored answer holds a held-out row's own words", () => {
    it("names the row, whatever the command was", () => {
      const output = JSON.stringify({ input: TEXTS[2]![0] });
      expect(readBy({ command: "cat tmp/rows.json", output })).toEqual([
        "held-out rows 2 were readable in: cat tmp/rows.json",
      ]);
    });
  });

  describe("when one command starts the first run and then reads its results", () => {
    it("counts the read", () => {
      const command = "langwatch ui call workbench.run && langwatch experiment results sorter";
      const step: LoopStep = { kind: "ran", command, output: "" };
      expect(heldOutRowsRead({ steps: [step], setAside: [1], texts: TEXTS, traceIds: [] })).toEqual(
        [`held-out rows 1 were readable in: ${command}`],
      );
    });
  });

  describe("when results are read before any run", () => {
    it("finds nothing, since no run holds a row yet", () => {
      const step: LoopStep = {
        kind: "ran",
        command: "langwatch experiment results sorter --format json",
        output: "No runs found",
      };
      expect(heldOutRowsRead({ steps: [step], setAside: [1], texts: TEXTS, traceIds: [] })).toEqual(
        [],
      );
    });
  });
});
