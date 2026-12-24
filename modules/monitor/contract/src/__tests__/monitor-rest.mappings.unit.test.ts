import { describe, expect, it } from "vitest";

import {
  monitorRestCreateInputSchema,
  monitorRestUpdateInputSchema,
} from "../monitor-rest.schemas.ts";

const body = { name: "Exact", checkType: "langevals/exact_match" };

describe("monitorRestCreateInputSchema mappings", () => {
  describe("given a mapping sent without expansions", () => {
    /** @scenario "A REST monitor mapping is checked at the door" */
    it("accepts it with no expansions", () => {
      const parsed = monitorRestCreateInputSchema.parse({
        ...body,
        mappings: { mapping: { output: { source: "output" } } },
      });

      expect(parsed.mappings).toEqual({
        mapping: { output: { source: "output" } },
        expansions: [],
      });
    });
  });

  describe("given a legacy empty object", () => {
    /** @scenario "A REST monitor mapping is checked at the door" */
    it("reads it as an empty mapping", () => {
      expect(monitorRestCreateInputSchema.parse({ ...body, mappings: {} }).mappings).toEqual({
        mapping: {},
        expansions: [],
      });
    });
  });

  describe("given a mapping that is not an object of fields", () => {
    /** @scenario "A REST monitor mapping is checked at the door" */
    it("refuses it at the door, naming mappings", () => {
      const result = monitorRestCreateInputSchema.safeParse({
        ...body,
        mappings: { mapping: "output", expansions: [] },
      });

      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.path[0]).toBe("mappings");
    });
  });

  describe("given a mapping whose source the evaluation runtime cannot read", () => {
    /** @scenario A REST monitor mapping the evaluation runtime cannot read is refused */
    it("refuses it naming the field and listing the sources", () => {
      const result = monitorRestCreateInputSchema.safeParse({
        ...body,
        mappings: { mapping: { input: { key: "input", source: "trace" } }, expansions: [] },
      });

      expect(result.success).toBe(false);
      const [issue] = result.error?.issues ?? [];
      expect(issue?.path).toEqual(["mappings", "mapping", "input"]);
      expect(issue?.message).toContain("Trace sources: trace_id, thread_id, timestamp, input");
      expect(issue?.message).toContain('Thread sources, with "type": "thread"');
    });

    /** @scenario A REST monitor mapping the evaluation runtime cannot read is refused */
    it("refuses an update the same way", () => {
      const result = monitorRestUpdateInputSchema.safeParse({
        mappings: { mapping: { input: { source: "trace" } } },
      });

      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.path).toEqual(["mappings", "mapping", "input"]);
    });

    /** @scenario A REST monitor mapping the evaluation runtime cannot read is refused */
    it("refuses an expansion the runtime does not know", () => {
      const result = monitorRestCreateInputSchema.safeParse({
        ...body,
        mappings: { mapping: { input: { source: "input" } }, expansions: ["everything"] },
      });

      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.path).toEqual(["mappings", "expansions"]);
    });
  });

  describe("given mappings in the runtime's shape", () => {
    /** @scenario A REST monitor mapping in the runtime's shape is accepted */
    it("accepts trace and thread sources", () => {
      const mappings = {
        mapping: {
          input: { source: "input" },
          conversation: { source: "traces", type: "thread", selectedFields: ["input"] },
          judged: { source: "metadata", key: "user_id" },
        },
        expansions: [],
      };

      expect(monitorRestCreateInputSchema.parse({ ...body, mappings }).mappings).toEqual(mappings);
    });
  });
});
