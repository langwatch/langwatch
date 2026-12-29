import { parseProcessConfig } from "@langwatch/config";
import { describe, expect, it } from "vitest";

import { traceConfig } from "../trace.config.ts";

const read = (environment: Record<string, string | undefined>) =>
  parseProcessConfig({ owners: [{ name: "trace", config: traceConfig }], environment }).trace;

describe("trace server configuration", () => {
  describe("given the tokenizer timeout is written the way the tokenizer reads it", () => {
    /** @scenario "A feature reads its configuration through its own schema" */
    it("carries it as written, so a duration the tokenizer accepts is not refused here", () => {
      expect(read({ TIKTOKEN_FETCH_TIMEOUT_MS: "10s" }).tokenizer.fetchTimeoutMs).toBe("10s");
    });
  });

  describe("given a deployment setting the tokenizer path and fetch timeout", () => {
    /** @scenario "The two tokenizer variables are read at the application's spellings" */
    it("reads TIKTOKENS_PATH and TIKTOKEN_FETCH_TIMEOUT_MS into the tokenizer slice", () => {
      expect(
        read({ TIKTOKENS_PATH: "/srv/bpe", TIKTOKEN_FETCH_TIMEOUT_MS: "2500" }).tokenizer,
      ).toEqual({ bpeDirectory: "/srv/bpe", fetchTimeoutMs: "2500", disabled: false });
    });
  });

  describe("given the two kill switches main read", () => {
    /** @scenario "The two kill switches are read at main's spellings and default off" */
    it("reads DISABLE_TOKENIZATION and LANGWATCH_DISABLE_CODING_AGENT_SPAN_FILTER as true only for 'true'", () => {
      const unset = read({});
      expect(unset.tokenizer.disabled).toBe(false);
      expect(unset.disableCodingAgentSpanFilter).toBe(false);
      const set = read({
        DISABLE_TOKENIZATION: "true",
        LANGWATCH_DISABLE_CODING_AGENT_SPAN_FILTER: "true",
      });
      expect(set.tokenizer.disabled).toBe(true);
      expect(set.disableCodingAgentSpanFilter).toBe(true);
      expect(read({ DISABLE_TOKENIZATION: "1" }).tokenizer.disabled).toBe(false);
    });
  });

  describe("given the import door's setting", () => {
    /** @scenario "The import setting is read from the environment" */
    it("reads LANGWATCH_TRACE_IMPORT_ENABLED as true only for 'true', beside the Cloud fact", () => {
      expect(read({})).toMatchObject({ traceImportEnabled: false, isSaas: false });
      expect(read({ LANGWATCH_TRACE_IMPORT_ENABLED: "true" }).traceImportEnabled).toBe(true);
      expect(read({ LANGWATCH_TRACE_IMPORT_ENABLED: "1" }).traceImportEnabled).toBe(false);
      expect(read({ IS_SAAS: "true" }).isSaas).toBe(true);
    });
  });

  describe("given the span pipeline's lane count", () => {
    /** @scenario "One variable has one owner across every process" */
    it("carries it as written, so producer and consumer clamp it identically", () => {
      expect(read({ TRACE_SPAN_PROCESSING_SHARDS: "8" }).spanProcessingShards).toBe("8");
    });
  });
});
