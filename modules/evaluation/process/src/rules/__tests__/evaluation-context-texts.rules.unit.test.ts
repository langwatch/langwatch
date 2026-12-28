import { describe, expect, it } from "vitest";

import { contextTextsOf } from "../evaluation-context-texts.rules.ts";

const chunks = [
  { document_id: "kb-returns-01", chunk_id: "0", content: "Returns: unused items within 30 days." },
  { document_id: "kb-returns-02", chunk_id: "1", content: "Used tents cannot be returned." },
];

describe("contextTextsOf", () => {
  describe("given RAG chunk objects from a trace mapping", () => {
    /** @scenario "RAG contexts reach the judge as the chunks' text" */
    it("sends each chunk's content, not its JSON envelope", () => {
      expect(contextTextsOf(JSON.stringify(chunks))).toEqual([
        "Returns: unused items within 30 days.",
        "Used tents cannot be returned.",
      ]);
      expect(contextTextsOf(chunks)).toEqual([
        "Returns: unused items within 30 days.",
        "Used tents cannot be returned.",
      ]);
    });

    /** @scenario "RAG contexts reach the judge as the chunks' text" */
    it("reads a chunk that arrives JSON-encoded inside the list", () => {
      expect(contextTextsOf(chunks.map((chunk) => JSON.stringify(chunk)))).toEqual([
        "Returns: unused items within 30 days.",
        "Used tents cannot be returned.",
      ]);
    });

    it("renders structured chunk content as text", () => {
      expect(contextTextsOf([{ document_id: "d", content: { price: 10 } }])).toEqual([
        '{"price":10}',
      ]);
    });
  });

  describe("given plain string contexts", () => {
    it("keeps them as they are", () => {
      expect(contextTextsOf(["first", "second"])).toEqual(["first", "second"]);
      expect(contextTextsOf('["first","second"]')).toEqual(["first", "second"]);
      expect(contextTextsOf("just one context")).toEqual(["just one context"]);
    });
  });

  describe("given an unmapped or empty contexts field", () => {
    /** @scenario "RAG contexts reach the judge as the chunks' text" */
    it("sends no contexts rather than one empty string", () => {
      expect(contextTextsOf("")).toEqual([]);
      expect(contextTextsOf("[]")).toEqual([]);
      expect(contextTextsOf(undefined)).toEqual([]);
      expect(contextTextsOf(null)).toEqual([]);
    });
  });
});
