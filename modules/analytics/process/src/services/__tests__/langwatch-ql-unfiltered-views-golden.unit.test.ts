/**
 * Pins the unpoliced views the private render lists. A deploy check allows exactly these grants,
 * so a new name (a new `__floor` twin, say) must reach that allow-list before it rolls out.
 * @see specs/lwql/api.feature
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { LangWatchQLAccessModelDefinitionService } from "../langwatch-ql-access-model-definition.service.ts";

const accessModelDefinition = LangWatchQLAccessModelDefinitionService.create();

describe("the unpoliced views list", () => {
  describe("given the default catalog", () => {
    /** @scenario "The unpoliced views list is pinned in a golden file" */
    it("matches lwql-unfiltered-views.txt; if not, update it and the deploy allow-list", () => {
      const golden = readFileSync(new URL("./lwql-unfiltered-views.txt", import.meta.url), "utf8");

      expect(accessModelDefinition.renderUnfilteredViewsFile().contents).toBe(golden);
    });
  });
});
