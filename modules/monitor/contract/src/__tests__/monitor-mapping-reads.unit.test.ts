/**
 * @vitest-environment node
 * @see specs/langy/langy-spending-confirmation.feature
 */
import { describe, expect, it } from "vitest";

import { mappingsReadMore } from "../monitor-rest.schemas.ts";

const mapped = (mapping: Record<string, unknown>) => ({ mapping, expansions: [] });
const INPUT = { source: "input" };
const OUTPUT = { source: "output" };
const both = mapped({ input: INPUT, output: OUTPUT });
const digest = (maxTokens?: number) =>
  mapped({ input: { source: "formatted_trace", ...(maxTokens ? { maxTokens } : {}) } });
const thread = (...selectedFields: string[]) =>
  mapped({ input: { type: "thread", source: "traces", selectedFields } });

describe("mappingsReadMore", () => {
  /** @scenario "Sending the judge more of the trace waits for a click" */
  it.each([
    [
      "a field is added",
      both,
      mapped({ input: INPUT, output: OUTPUT, spans: { source: "spans" } }),
    ],
    ["a field is swapped", both, mapped({ input: INPUT, output: { source: "formatted_trace" } })],
    ["the same field is sent twice", both, mapped({ a: INPUT, b: INPUT, c: OUTPUT })],
    ["the evaluator's own fields come back", both, mapped({})],
    ["the mappings are cleared", both, null],
    ["the first fields are named", mapped({}), both],
    [
      "one metadata key becomes all of them",
      mapped({ input: { source: "metadata", key: "plan" } }),
      mapped({ input: { source: "metadata" } }),
    ],
    ["the trace may be longer", digest(1_000), digest(2_000)],
    ["the trace is no longer cut", digest(1_000), digest()],
    ["one more field of each trace is picked", thread("input"), thread("input", "output")],
    ["a thread that picked no field picks another", thread(), thread("input", "spans")],
  ])("is true when %s", (_what, before, after) => {
    expect(mappingsReadMore({ before, after })).toBe(true);
  });

  /** @scenario "Lowering the cost of an online evaluation that is on asks for no click" */
  it.each([
    ["a field is removed", both, mapped({ input: INPUT })],
    ["a field is unset", both, mapped({ input: INPUT, output: { source: "" } })],
    ["a field goes to another variable", both, mapped({ question: INPUT, answer: OUTPUT })],
    ["nothing changes", both, both],
    ["neither names a field", null, mapped({})],
    ["the trace is cut shorter", digest(), digest(1_000)],
    ["fewer fields of each trace are picked", thread("input", "output"), thread("input")],
    ["a thread that picked no field names those it sent", thread(), thread("trace_id", "input")],
    [
      "the same fields come in another order",
      mapped({ all: { source: "metadata" }, plan: { source: "metadata", key: "plan" } }),
      mapped({ plan: { source: "metadata", key: "plan" }, all: { source: "metadata" } }),
    ],
    [
      "one metadata key is picked",
      mapped({ input: { source: "metadata" } }),
      mapped({ input: { source: "metadata", key: "plan" } }),
    ],
  ])("is false when %s", (_what, before, after) => {
    expect(mappingsReadMore({ before, after })).toBe(false);
  });
});
