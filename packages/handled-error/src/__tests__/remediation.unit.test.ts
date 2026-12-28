import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { REMEDIATION_CODES, REMEDIATION_DOC_PATHS, remediation } from "../remediation.ts";

// packages/handled-error/src/__tests__ → repo root → docs/
const DOCS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../docs");

describe("error remediation registry", () => {
  it.each(REMEDIATION_DOC_PATHS)("docs page exists: %s", (docsPath) => {
    expect(
      existsSync(path.join(DOCS_ROOT, `${docsPath.slice(1)}.mdx`)),
      `${docsPath} must map to a real file under docs/`,
    ).toBe(true);
  });

  describe("when the dataset storage root is not writable", () => {
    /** @scenario The remediation names the two ways an operator fixes it */
    it("names the object storage bucket and the local storage path", () => {
      const tips = remediation("storage_not_writable").tips ?? [];

      expect(tips.some((tip) => tip.includes("S3_BUCKET_NAME"))).toBe(true);
      expect(tips.some((tip) => tip.includes("LANGWATCH_LOCAL_STORAGE_PATH"))).toBe(true);
    });
  });

  describe("when no model is configured for a feature", () => {
    /** @scenario The missing-model refusal names the settings page that fixes it */
    it("names the Default Models page, the organization scope, and the documentation", () => {
      const { tips = [], docsUrl } = remediation("model_not_configured");

      expect(tips.some((tip) => tip.includes("Default Models"))).toBe(true);
      expect(tips.some((tip) => tip.includes("organization scope"))).toBe(true);
      expect(docsUrl).toContain("/platform/model-providers");
    });
  });

  describe("when a connected agent's environment cannot be resolved", () => {
    /** @scenario "The unresolved refusal says a personal development agent is visible only to its owner" */
    it("says a personal development agent is visible only to its owner and how to share it", () => {
      const tips = remediation("agent_environment_unresolved").tips ?? [];

      expect(tips.some((tip) => tip.includes("visible only to its owner"))).toBe(true);
      expect(tips.some((tip) => tip.includes("LANGWATCH_AGENT_ENVIRONMENT"))).toBe(true);
    });
  });

  describe("when LangWatchQL cannot answer for a workspace", () => {
    describe("when the cause can clear on retry, such as a key map still filling in", () => {
      /** @scenario "An analytics SQL refusal a retry can clear says to try again shortly" */
      it("says to try again shortly", () => {
        const tips = remediation("lwql_unavailable", { retryable: true }).tips ?? [];

        expect(tips.some((tip) => tip.includes("try again shortly"))).toBe(true);
        expect(tips.some((tip) => tip.includes("key map may still be filling in"))).toBe(true);
      });
    });

    describe("when the cause lasts, such as LangWatchQL not set up or a key map conflict", () => {
      /** @scenario "An analytics SQL refusal that lasts gives the setup step and no retry" */
      it("sends the reader to an administrator and never mentions a retry", () => {
        const tips = remediation("lwql_unavailable").tips ?? [];

        expect(tips.some((tip) => tip.includes("administrator"))).toBe(true);
        expect(tips.some((tip) => /try again|retry/i.test(tip))).toBe(false);
      });
    });
  });

  describe("when a code registers no separate tips for a retryable cause", () => {
    it("gives the same tips whether or not the error is retryable", () => {
      expect(remediation("clickhouse_unavailable", { retryable: true })).toEqual(
        remediation("clickhouse_unavailable"),
      );
    });
  });

  it("has no duplicate codes", () => {
    expect(new Set(REMEDIATION_CODES).size).toBe(REMEDIATION_CODES.length);
  });

  it("every entry carries at least one remediation channel", () => {
    for (const code of REMEDIATION_CODES) {
      const r = remediation(code);
      expect(
        (r.tips?.length ?? 0) > 0 || r.docsUrl !== undefined,
        `${code} must define tips or a docs link`,
      ).toBe(true);
    }
  });
});
